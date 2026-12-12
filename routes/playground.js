const { allowsPlaygroundOrigin } = require('../lib/config');
const crypto = require('crypto');
const { pool } = require('../db');
const { requireUser, requirePlayground, signToken, verifyToken } = require('../lib/auth');
const { sendToUsername, onlineUsernames } = require('../lib/ws-registry');
const { sampleQuestions } = require('../lib/playground-store');
const billiards = require('../lib/billiards-room');

const { MAP_NAMES, ROTATION } = require('../lib/spear-maps');

const consumedTickets = new Map();
const GAME_TYPES = new Map([
    ['tang_wang', '唐王争霸赛'],
    ['spear_duel', '飞矛竞技场'],
    ['doudizhu', '斗地主'],
    ['billiards', '台球'],
    ['whack_mole', '打地鼠']
]);

function rememberTicket(nonce) {
    consumedTickets.set(nonce, Date.now() + 2 * 60 * 1000);
}
function consumeTicket(nonce) {
    const expires = consumedTickets.get(nonce);
    consumedTickets.delete(nonce);
    return Boolean(expires && expires > Date.now());
}
function inviteView(row) {
    return {
        id: row.id,
        inviter: row.inviter_username,
        invitee: row.invitee_username,
        gameType: row.game_type,
        gameName: GAME_TYPES.get(row.game_type) || row.game_type,
        message: row.message || '',
        roomId: row.room_id || null,
        status: row.status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        respondedAt: row.responded_at || null
    };
}

function roomIdFrom(value) {
    const id = String(value || '').trim().toUpperCase();
    return /^[A-Z0-9]{6,16}$/.test(id) ? id : '';
}

function resultFrom(body) {
    const answers = Array.isArray(body.answers) ? body.answers.slice(0, 50).map((item) => ({
        question: Number.parseInt(item.question, 10) || 0,
        option: Number.parseInt(item.option, 10),
        tangDu: Math.max(0, Math.min(100, Number.parseInt(item.tangDu, 10) || 0)),
        timedOut: item.timedOut === true
    })) : [];
    return {
        score: Math.max(0, Math.min(5000, Number.parseInt(body.score, 10) || 0)),
        answered: Math.max(0, Math.min(50, Number.parseInt(body.answered, 10) || answers.length)),
        durationMs: Math.max(0, Math.min(3600000, Number.parseInt(body.durationMs, 10) || 0)),
        answers
    };
}
async function areFriends(a, b) {
    const [rows] = await pool.query(
        `SELECT id FROM friend_requests WHERE status = 'accepted'
         AND ((from_username = ? AND to_username = ?) OR (from_username = ? AND to_username = ?)) LIMIT 1`,
        [a, b, b, a]
    );
    return rows.length > 0;
}

module.exports = function registerPlaygroundApi(app) {
    // 默认允许同一站点的浏览器；独立站点可配置精确的来源。
    app.use('/api/playground', (req, res, next) => {
        const origin = req.headers.origin;
        if (allowsPlaygroundOrigin(origin, req.get('host'))) {
            res.setHeader('Access-Control-Allow-Origin', origin);
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-DRC-Token');
            res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
            res.setHeader('Vary', 'Origin');
        }
        if (req.method === 'OPTIONS') return res.sendStatus(204);
        next();
    });

    app.get('/api/playground/version', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        let winner = null;
        try {
            const [rows] = await pool.query(
                `SELECT u.username, u.playground_declaration,
                        COALESCE(SUM(CASE WHEN m.host_user_id = u.id THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(m.host_result_json, '$.score')) AS UNSIGNED)
                                          WHEN m.guest_user_id = u.id THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(m.guest_result_json, '$.score')) AS UNSIGNED) ELSE 0 END), 0) AS score
                 FROM users u LEFT JOIN playground_matches m ON m.game_type = 'tang_wang' AND m.status = 'finished' AND (m.host_user_id = u.id OR m.guest_user_id = u.id)
                 WHERE u.is_active = TRUE GROUP BY u.id HAVING score > 0 ORDER BY score DESC, u.username ASC LIMIT 1`
            );
            if (rows[0]) winner = { username: rows[0].username, declaration: rows[0].playground_declaration || '', score: Number(rows[0].score) || 0 };
        } catch (_) {}
        res.json({ success: true, version: process.env.PLAYGROUND_WEB_VERSION || 'tang-wang-2', winner });
    });

    app.post('/api/playground/auth/ticket', requireUser, (req, res) => {
        if (req.user.type !== 'user') return res.json({ success: false, message: '管理员账号不能进入游乐场' });
        const nonce = crypto.randomBytes(18).toString('hex');
        rememberTicket(nonce);
        const ticket = signToken({ type: 'playground_ticket', uid: req.user.uid, username: req.user.username, nonce }, 60 * 1000);
        res.json({ success: true, ticket, expiresIn: 60 });
    });

    app.post('/api/playground/auth/exchange', async (req, res) => {
        const ticket = String(req.body.ticket || '');
        const payload = verifyToken(ticket);
        if (!payload || payload.type !== 'playground_ticket' || !consumeTicket(payload.nonce)) {
            return res.status(401).json({ success: false, message: '授权票据无效或已使用' });
        }
        const [users] = await pool.query('SELECT id, username, is_active FROM users WHERE id = ?', [payload.uid]);
        if (users.length === 0 || !users[0].is_active) return res.status(403).json({ success: false, message: '账号不可用' });
        const sessionToken = signToken({ type: 'playground', uid: users[0].id, username: users[0].username }, 2 * 60 * 60 * 1000);
        res.json({ success: true, token: sessionToken, user: { id: users[0].id, username: users[0].username } });
    });

    app.get('/api/playground/rooms/:roomId/type', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        if (billiards.lookup(roomId)) return res.json({ success: true, gameType: 'billiards' });
        try {
            const [rows] = await pool.query(`SELECT game_type FROM playground_matches
                WHERE room_id=? AND created_at>DATE_SUB(NOW(), INTERVAL 2 HOUR) AND status IN ('waiting','started')`, [roomId]);
            if (!rows[0]) return res.status(404).json({ success: false, message: '房间不存在或已过期' });
            res.json({ success: true, gameType: rows[0].game_type });
        } catch (error) { console.error('playground room lookup:', error.message); res.status(500).json({ success:false,message:'无法查询房间' }); }
    });

    app.post('/api/playground/spear-duel/rooms', requirePlayground, async (req, res) => {
        const map = req.body?.map, transport = req.body?.transport === undefined ? 'server' : req.body.transport;
        if (transport!=='server'&&transport!=='p2p') return res.status(400).json({success:false,message:'联机方式无效'});
        if (map!==ROTATION&&(!Number.isInteger(map)||map<0||map>=MAP_NAMES.length)) return res.status(400).json({success:false,message:'地图无效'});
        try {
            for (let attempt=0; attempt<4; attempt++) {
                const roomId=crypto.randomBytes(4).toString('hex').toUpperCase();
                try {
                    await pool.query(`INSERT INTO playground_matches (room_id,game_type,host_user_id,question_count,speed_seconds,questions_json,status)
                        VALUES (?, 'spear_duel', ?, 0, 0, ?, 'waiting')`, [roomId,req.user.uid,JSON.stringify({map,transport})]);
                    return res.json({success:true,roomId});
                } catch (error) { if (error.code!=='ER_DUP_ENTRY') throw error; }
            }
            res.status(503).json({success:false,message:'房间创建失败，请重试'});
        } catch (error) {console.error('create spear room:',error.message);res.status(500).json({success:false,message:'房间创建失败'});}
    });

    app.post('/api/playground/spear-duel/rooms/:roomId/join', requirePlayground, async (req, res) => {
        const roomId=roomIdFrom(req.params.roomId),uid=req.user.uid;
        if (!roomId) return res.status(400).json({success:false,message:'房间码无效'});
        const filter=`room_id=? AND game_type='spear_duel' AND status IN ('waiting','started') AND created_at>DATE_SUB(NOW(),INTERVAL 2 HOUR)`;
        try {
            await pool.query(`UPDATE playground_matches SET guest_user_id=?,status='started',started_at=COALESCE(started_at,NOW())
                WHERE ${filter} AND host_user_id<>? AND (guest_user_id IS NULL OR guest_user_id=?)`,[uid,roomId,uid,uid]);
            const [rows]=await pool.query(`SELECT host_user_id,guest_user_id FROM playground_matches WHERE ${filter}`,[roomId]);
            if(!rows[0])return res.status(404).json({success:false,message:'飞矛房间不存在或已过期'});
            const role=Number(rows[0].host_user_id)===Number(uid)?'host':Number(rows[0].guest_user_id)===Number(uid)?'guest':null;
            if(!role)return res.status(409).json({success:false,message:'房间已满'});
            res.json({success:true,roomId,role});
        } catch(error){console.error('join spear room:',error.message);res.status(500).json({success:false,message:'加入房间失败'});}
    });

    app.post('/api/playground/tang-wang/rooms', requirePlayground, async (req, res) => {
        const requestedCount = Number.parseInt(req.body.questionCount, 10);
        const questionCount = Number.isFinite(requestedCount) ? Math.max(0, Math.min(50, requestedCount)) : 10;
        const speedSeconds = [3, 5, 8].includes(Number.parseInt(req.body.speedSeconds, 10))
            ? Number.parseInt(req.body.speedSeconds, 10) : 5;
        try {
            const questions = sampleQuestions(questionCount);
            if (questions.length === 0) return res.status(503).json({ success: false, message: '题库暂时为空，请联系管理员导入题目' });
            let roomId = '';
            let inserted = false;
            for (let attempt = 0; attempt < 4 && !inserted; attempt += 1) {
                roomId = crypto.randomBytes(5).toString('hex').slice(0, 8).toUpperCase();
                try {
                    await pool.query(
                        `INSERT INTO playground_matches
                         (room_id, game_type, host_user_id, question_count, speed_seconds, questions_json, status)
                         VALUES (?, 'tang_wang', ?, ?, ?, ?, 'waiting')`,
                        [roomId, req.user.uid, questions.length, speedSeconds, JSON.stringify(questions)]
                    );
                    inserted = true;
                } catch (error) {
                    if (!/duplicate|unique/i.test(String(error.message || ''))) throw error;
                }
            }
            if (!inserted) return res.status(503).json({ success: false, message: '房间创建失败，请重试' });
            res.json({
                success: true,
                roomId,
                role: 'host',
                gameType: 'tang_wang',
                questionCount: questions.length,
                speedSeconds,
                questions
            });
        } catch (error) {
            console.error('create playground match error:', error);
            res.status(500).json({ success: false, message: '房间创建失败' });
        }
    });

    app.post('/api/playground/tang-wang/rooms/:roomId/join', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        try {
            const [rooms] = await pool.query(
                `SELECT room_id, game_type, host_user_id, guest_user_id, question_count, speed_seconds, status
                 FROM playground_matches WHERE room_id = ? AND game_type = 'tang_wang' AND created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR) LIMIT 1`,
                [roomId]
            );
            if (rooms.length === 0) return res.status(404).json({ success: false, message: '房间不存在或已过期' });
            const room = rooms[0];
            if (Number(room.host_user_id) === Number(req.user.uid)) return res.status(409).json({ success: false, message: '不能加入自己创建的房间' });
            if (room.guest_user_id && Number(room.guest_user_id) !== Number(req.user.uid)) {
                return res.status(409).json({ success: false, message: '房间已经有对手' });
            }
            if (room.status === 'finished' || room.status === 'cancelled') return res.status(409).json({ success: false, message: '房间已结束' });
            await pool.query(
                `UPDATE playground_matches SET guest_user_id = ?, status = 'started', started_at = COALESCE(started_at, NOW())
                 WHERE room_id = ? AND game_type = 'tang_wang' AND (guest_user_id IS NULL OR guest_user_id = ?)`,
                [req.user.uid, roomId, req.user.uid]
            );
            res.json({ success: true, roomId, role: 'guest', gameType: room.game_type, questionCount: room.question_count, speedSeconds: room.speed_seconds });
        } catch (error) {
            console.error('join playground match error:', error);
            res.status(500).json({ success: false, message: '加入房间失败' });
        }
    });

    app.get('/api/playground/tang-wang/rooms/:roomId', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        const [rooms] = await pool.query(
            `SELECT m.room_id, m.game_type, m.host_user_id, m.guest_user_id, m.question_count, m.speed_seconds, m.status,
                    u1.username AS host_username, u2.username AS guest_username
             FROM playground_matches m JOIN users u1 ON u1.id = m.host_user_id
             LEFT JOIN users u2 ON u2.id = m.guest_user_id
             WHERE m.room_id = ? AND m.game_type = 'tang_wang' AND m.created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR) LIMIT 1`,
            [roomId]
        );
        if (rooms.length === 0) return res.status(404).json({ success: false, message: '房间不存在或已过期' });
        const room = rooms[0];
        if (Number(room.host_user_id) !== Number(req.user.uid) && Number(room.guest_user_id) !== Number(req.user.uid)) {
            return res.status(403).json({ success: false, message: '你不在该房间内' });
        }
        res.json({ success: true, room: {
            roomId: room.room_id, gameType: room.game_type, status: room.status,
            questionCount: room.question_count, speedSeconds: room.speed_seconds,
            host: room.host_username, guest: room.guest_username || null
        } });
    });

    app.get('/api/playground/tang-wang/rooms/:roomId/questions', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        const [rooms] = await pool.query(`SELECT host_user_id, questions_json FROM playground_matches WHERE room_id = ? AND game_type = 'tang_wang' LIMIT 1`, [roomId]);
        if (rooms.length === 0) return res.status(404).json({ success: false, message: '房间不存在' });
        if (Number(rooms[0].host_user_id) !== Number(req.user.uid)) return res.status(403).json({ success: false, message: '只有房主可以读取题目' });
        let questions;
        try { questions = JSON.parse(rooms[0].questions_json); } catch (_) { return res.status(500).json({ success: false, message: '题目数据损坏' }); }
        res.json({ success: true, questions });
    });

    app.post('/api/playground/tang-wang/rooms/:roomId/result', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        const result = resultFrom(req.body || {});
        const [rooms] = await pool.query(`SELECT host_user_id, guest_user_id, question_count, host_result_json, guest_result_json, status FROM playground_matches WHERE room_id = ? AND game_type = 'tang_wang' LIMIT 1`, [roomId]);
        if (rooms.length === 0) return res.status(404).json({ success: false, message: '房间不存在' });
        const room = rooms[0];
        const isHost = Number(room.host_user_id) === Number(req.user.uid);
        const isGuest = Number(room.guest_user_id) === Number(req.user.uid);
        if (!isHost && !isGuest) return res.status(403).json({ success: false, message: '你不在该房间内' });
        result.answers = result.answers.slice(0, Number(room.question_count) || 50);
        result.answered = Math.min(result.answered, Number(room.question_count) || 50);
        result.score = Math.min(result.score, (Number(room.question_count) || 50) * 100);
        const column = isHost ? 'host_result_json' : 'guest_result_json';
        const otherResult = isHost ? room.guest_result_json : room.host_result_json;
        const nextStatus = otherResult ? 'finished' : 'started';
        await pool.query(`UPDATE playground_matches SET ${column} = ?, status = ?, finished_at = ${otherResult ? 'NOW()' : 'finished_at'} WHERE room_id = ? AND game_type = 'tang_wang'`, [JSON.stringify(result), nextStatus, roomId]);
        res.json({ success: true, status: nextStatus, result });
    });

    app.get('/api/playground/tang-wang/rooms/:roomId/result', requirePlayground, async (req, res) => {
        const roomId = roomIdFrom(req.params.roomId);
        if (!roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        const [rooms] = await pool.query(
            `SELECT m.host_user_id, m.guest_user_id, m.host_result_json, m.guest_result_json, m.status,
                    u1.username AS host_username, u2.username AS guest_username
             FROM playground_matches m JOIN users u1 ON u1.id = m.host_user_id
             LEFT JOIN users u2 ON u2.id = m.guest_user_id WHERE m.room_id = ? AND m.game_type = 'tang_wang' LIMIT 1`,
            [roomId]
        );
        if (rooms.length === 0) return res.status(404).json({ success: false, message: '房间不存在' });
        const room = rooms[0];
        if (Number(room.host_user_id) !== Number(req.user.uid) && Number(room.guest_user_id) !== Number(req.user.uid)) {
            return res.status(403).json({ success: false, message: '你不在该房间内' });
        }
        const parse = (value) => { try { return value ? JSON.parse(value) : null; } catch (_) { return null; } };
        res.json({ success: true, status: room.status, players: [
            { username: room.host_username, role: 'host', result: parse(room.host_result_json) },
            { username: room.guest_username, role: 'guest', result: parse(room.guest_result_json) }
        ] });
    });

    app.get('/api/playground/me', requirePlayground, async (req, res) => {
        if (Object.prototype.hasOwnProperty.call(req.query, 'declaration')) {
            const declaration = String(req.query.declaration || '').trim().slice(0, 160);
            await pool.query('UPDATE users SET playground_declaration = ? WHERE id = ?', [declaration, req.user.uid]);
        }
        const [rows] = await pool.query('SELECT id, username, playground_declaration FROM users WHERE id = ? AND is_active = TRUE', [req.user.uid]);
        if (rows.length === 0) return res.status(403).json({ success: false, message: '账号不可用' });
        res.json({ success: true, user: rows[0] });
    });

    app.get('/api/playground/friends', requirePlayground, async (req, res) => {
        const [rows] = await pool.query(
            `SELECT CASE WHEN from_username = ? THEN to_username ELSE from_username END AS username
             FROM friend_requests WHERE status = 'accepted' AND (from_username = ? OR to_username = ?) ORDER BY username`,
            [req.user.username, req.user.username, req.user.username]
        );
        res.json({ success: true, friends: rows });
    });

    app.get('/api/playground/online', requirePlayground, (req, res) => {
        const usernames = onlineUsernames();
        res.json({ success: true, count: usernames.length, usernames: usernames.slice(0, 100) });
    });

    app.get('/api/playground/leaderboard', requirePlayground, async (req, res) => {
        try {
            const [rows] = await pool.query(
                `SELECT u1.username AS host_username, u2.username AS guest_username, host_result_json, guest_result_json
                 FROM playground_matches m JOIN users u1 ON u1.id = m.host_user_id
                 LEFT JOIN users u2 ON u2.id = m.guest_user_id WHERE m.game_type = 'tang_wang' AND m.status = 'finished' ORDER BY m.finished_at DESC LIMIT 500`
            );
            const totals = new Map();
            const add = (username, raw) => {
                if (!username || !raw) return;
                let result;
                try { result = JSON.parse(raw); } catch (_) { return; }
                const current = totals.get(username) || { username, score: 0, games: 0 };
                current.score += Number(result.score) || 0;
                current.games += 1;
                totals.set(username, current);
            };
            rows.forEach((row) => { add(row.host_username, row.host_result_json); add(row.guest_username, row.guest_result_json); });
            const leaderboard = Array.from(totals.values()).sort((a, b) => b.score - a.score).slice(0, 20);
            const [users] = await pool.query('SELECT username, playground_declaration FROM users WHERE is_active = TRUE ORDER BY username');
            const byName = new Map(leaderboard.map((item) => [item.username, item]));
            const allUsers = users.map((user) => {
                const item = byName.get(user.username) || { username: user.username, score: 0, games: 0 };
                return { username: item.username, score: item.score, games: item.games, declaration: user.playground_declaration || '' };
            }).sort((a, b) => b.score - a.score || a.username.localeCompare(b.username));
            res.json({ success: true, leaderboard: allUsers });
        } catch (error) {
            console.error('playground leaderboard error:', error);
            res.status(500).json({ success: false, message: '排行榜暂时不可用' });
        }
    });

    app.post('/api/playground/invites', requirePlayground, async (req, res) => {
        const invitee = String(req.body.invitee || '').trim();
        const gameType = String(req.body.gameType || '').trim();
        const message = String(req.body.message || '').trim().slice(0, 300);
        const roomId = req.body.roomId ? roomIdFrom(req.body.roomId) : null;
        if (!invitee || !GAME_TYPES.has(gameType)) return res.status(400).json({ success: false, message: '邀请对象或游戏类型无效' });
        if (gameType === 'doudizhu' && !roomId) return res.status(400).json({ success:false, message:'请选择斗地主房间' });
        if (req.body.roomId && !roomId) return res.status(400).json({ success: false, message: '房间码无效' });
        if (gameType === 'billiards') {
            if (!billiards.canInvite(billiards.lookup(roomId), req.user.uid)) {
                return res.status(403).json({ success: false, message: '只能邀请加入你创建且有空位的台球等候室' });
            }
        } else if (roomId) {
            const [rooms] = await pool.query('SELECT host_user_id, game_type, status FROM playground_matches WHERE room_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 2 HOUR) LIMIT 1', [roomId]);
            if (rooms.length === 0 || Number(rooms[0].host_user_id) !== Number(req.user.uid) || rooms[0].game_type !== gameType || !['waiting', 'started'].includes(rooms[0].status) || (['spear_duel', 'doudizhu'].includes(gameType) && rooms[0].status !== 'waiting')) {
                return res.status(403).json({ success: false, message: '只能邀请加入自己创建的有效房间' });
            }
        }
        if (invitee === req.user.username || !(await areFriends(req.user.username, invitee))) {
            return res.status(403).json({ success: false, message: '只能邀请已成为好友的用户' });
        }
        const [targets] = await pool.query('SELECT id, username, is_active FROM users WHERE username = ?', [invitee]);
        if (targets.length === 0 || !targets[0].is_active) return res.status(404).json({ success: false, message: '用户不存在或已停用' });
        const [existing] = await pool.query(
            `SELECT id FROM playground_invites WHERE inviter_user_id = ? AND invitee_user_id = ? AND status = 'pending' AND expires_at > NOW() LIMIT 1`,
            [req.user.uid, targets[0].id]
        );
        if (existing.length > 0) return res.status(409).json({ success: false, message: '已有未处理的邀请' });
        const [result] = await pool.query(
            `INSERT INTO playground_invites (inviter_user_id, invitee_user_id, game_type, message, room_id, status, expires_at)
             VALUES (?, ?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL 5 MINUTE))`,
            [req.user.uid, targets[0].id, gameType, message, roomId]
        );
        const [rows] = await pool.query(
            `SELECT i.*, u1.username AS inviter_username, u2.username AS invitee_username
             FROM playground_invites i JOIN users u1 ON u1.id = i.inviter_user_id JOIN users u2 ON u2.id = i.invitee_user_id WHERE i.id = ?`,
            [result.insertId]
        );
        if (!rows[0]) return res.status(500).json({ success: false, message: '邀请创建失败' });
        const invite = inviteView(rows[0]);
        sendToUsername(invitee, { type: 'playground_invite', invite });
        res.json({ success: true, invite });
    });

    app.get('/api/playground/invites/pending', requireUser, async (req, res) => {
        if (req.user.type !== 'user') return res.json({ success: true, invites: [] });
        const [rows] = await pool.query(
            `SELECT i.*, u1.username AS inviter_username, u2.username AS invitee_username
             FROM playground_invites i JOIN users u1 ON u1.id = i.inviter_user_id JOIN users u2 ON u2.id = i.invitee_user_id
             WHERE i.invitee_user_id = ? AND i.status = 'pending' AND i.expires_at > NOW() ORDER BY i.created_at DESC LIMIT 20`,
            [req.user.uid]
        );
        res.json({ success: true, invites: rows.map(inviteView) });
    });

    app.post('/api/playground/invites/:id/respond', requireUser, async (req, res) => {
        if (req.user.type !== 'user') return res.status(403).json({ success: false, message: '管理员账号不能处理邀请' });
        const id = Number.parseInt(req.params.id, 10);
        const accepted = req.body.accept === true || req.body.accept === 'true';
        if (!id) return res.status(400).json({ success: false, message: '邀请 ID 无效' });
        const [result] = await pool.query(
            `UPDATE playground_invites SET status = ?, responded_at = NOW()
             WHERE id = ? AND invitee_user_id = ? AND status = 'pending' AND expires_at > NOW()`,
            [accepted ? 'accepted' : 'rejected', id, req.user.uid]
        );
        if (result.affectedRows === 0) return res.status(409).json({ success: false, message: '邀请已过期或已处理' });
        const [rows] = await pool.query(
            `SELECT i.*, u1.username AS inviter_username, u2.username AS invitee_username
             FROM playground_invites i JOIN users u1 ON u1.id = i.inviter_user_id JOIN users u2 ON u2.id = i.invitee_user_id WHERE i.id = ?`,
            [id]
        );
        if (!rows[0]) return res.status(500).json({ success: false, message: '邀请状态读取失败' });
        const invite = inviteView(rows[0]);
        sendToUsername(invite.inviter, { type: 'playground_invite_update', invite });
        res.json({ success: true, invite });
    });
};
