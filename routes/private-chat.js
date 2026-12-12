/*
 * 从 server.js 行 143-259 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerPrivateChatApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, conversationId, isAdminUser } = require('../db');
const { requireUser } = require('../lib/auth');
const { clients } = require('../lib/ws-registry');
const { canReadPrivateConversation } = require('../chat-policy');

module.exports = function registerPrivateChatApi(app) {
app.post('/api/chat/private/send', requireUser, async (req, res) => {
    try {
        const { toUsername, content } = req.body;
        if (!toUsername || !content || !content.trim()) return res.json({ success: false, message: '参数不完整' });
        if (content.length > 1000) return res.json({ success: false, message: '消息太长' });
        // 验证是好友关系
        const [fr] = await pool.query(
            `SELECT id FROM friend_requests WHERE status = 'accepted' AND ((from_username = ? AND to_username = ?) OR (from_username = ? AND to_username = ?)) LIMIT 1`,
            [req.user.username, toUsername, toUsername, req.user.username]
        );
        if (fr.length === 0 && !(await isAdminUser(req.user.username))) return res.json({ success: false, message: '还不是好友' });

        const convId = conversationId(req.user.username, toUsername);
        const [result] = await pool.query(
            'INSERT INTO private_messages (from_username, to_username, conversation_id, content) VALUES (?, ?, ?, ?)',
            [req.user.username, toUsername, convId, content.trim()]
        );
        // 广播给收发双方（含发送者自己，回显）
        const privPayload = JSON.stringify({
            type: 'chat_message',
            chat_type: 'private',
            target: toUsername,
            message: {
                id: result.insertId,
                username: req.user.username,
                content: content.trim(),
                isAdmin: false,
                createdAt: new Date().toISOString(),
                isRead: false
            },
            timestamp: Date.now()
        });
        for (const [id, client] of clients) {
            if ((client.username === req.user.username || client.username === toUsername) && client.ws.readyState === 1) {
                try { client.ws.send(privPayload); } catch (_) {}
            }
        }
        // 推送私聊未读给接收方
        (async () => {
            try {
                for (const [id, client] of clients) {
                    if (client.username === toUsername && client.ws.readyState === 1) {
                        const [readRow] = await pool.query(
                            'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
                            [toUsername, convId]
                        );
                        const lastReadId = readRow.length > 0 ? readRow[0].last_read_id : 0;
                        const [[unread]] = await pool.query(
                            'SELECT COUNT(*) AS c FROM private_messages WHERE conversation_id = ? AND id > ? AND from_username != ?',
                            [convId, lastReadId, toUsername]
                        );
                        try {
                            client.ws.send(JSON.stringify({
                                type: 'unread_update',
                                group_unread: {},
                                private_unread: { [req.user.username]: unread.c },
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                    }
                }
            } catch (_) {}
        })();
        res.json({ success: true, data: { id: result.insertId } });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 撤回私聊消息（本人或平台管理员）；软删除，双方渲染为"消息已撤回"
app.post('/api/chat/private/message-delete', requireUser, async (req, res) => {
    try {
        const { messageId, targetUser } = req.body;
        const mid = parseInt(messageId);
        if (!mid || !targetUser) return res.json({ success: false, message: '缺少参数' });
        const convId = conversationId(req.user.username, targetUser);
        const [rows] = await pool.query(
            'SELECT from_username, deleted_at FROM private_messages WHERE id = ? AND conversation_id = ?',
            [mid, convId]
        );
        if (rows.length === 0) return res.json({ success: false, message: '消息不存在' });
        if (rows[0].deleted_at) return res.json({ success: true, data: { id: mid, alreadyDeleted: true } });
        // 管理员可在后台管理任意会话，因此这里放行管理员
        if (rows[0].from_username !== req.user.username && !(await isAdminUser(req.user.username))) {
            return res.json({ success: false, message: '只能撤回自己的消息' });
        }
        await pool.query(
            'UPDATE private_messages SET deleted_at = NOW(), deleted_by = ? WHERE id = ? AND deleted_at IS NULL',
            [req.user.username, mid]
        );

        // 只发收发双方（与 /api/chat/private/send 的回显范围一致；私聊消息本身也不推管理端）
        const payload = JSON.stringify({
            type: 'message_deleted',
            chat_type: 'private',
            from: req.user.username,
            target: targetUser,
            messageId: mid,
            timestamp: Date.now()
        });
        for (const [id, client] of clients) {
            if ((client.username === req.user.username || client.username === targetUser) && client.ws.readyState === 1) {
                try { client.ws.send(payload); } catch (_) {}
            }
        }

        res.json({ success: true, data: { id: mid } });
    } catch (e) {
        console.error('private message delete error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

app.get('/api/chat/private/messages', requireUser, async (req, res) => {
    try {
        const { with: withUser } = req.query;
        if (!withUser) return res.json({ success: false, message: '缺少参数' });
        if (withUser === req.user.username) return res.json({ success: false, message: '不能查看与自己的会话' });
        // 仅好友（或管理员）可查看私聊记录，防止越权读取
        const isAdminReader = await isAdminUser(req.user.username);
        let isFriend = false;
        if (!isAdminReader) {
            const [fr] = await pool.query(
                `SELECT id FROM friend_requests WHERE status = 'accepted' AND ((from_username = ? AND to_username = ?) OR (from_username = ? AND to_username = ?)) LIMIT 1`,
                [req.user.username, withUser, withUser, req.user.username]
            );
            isFriend = fr.length > 0;
        }
        if (!canReadPrivateConversation({ isAdminReader, isFriend })) {
            return res.json({ success: false, message: '还不是好友，无法查看会话' });
        }
        const after = parseInt(req.query.after) || 0;
        const before = parseInt(req.query.before) || 0;
        const latest = req.query.latest === '1' || req.query.latest === 'true';
        const convId = conversationId(req.user.username, withUser);
        let msgs;
        if (latest) {
            const [rows] = await pool.query(
                "SELECT id, from_username, to_username, content, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM private_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 100",
                [convId]
            );
            msgs = rows.reverse();
        } else if (before > 0) {
            const [rows] = await pool.query(
                "SELECT id, from_username, to_username, content, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM private_messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT 100",
                [convId, before]
            );
            msgs = rows.reverse();
        } else {
            const [rows] = await pool.query(
                "SELECT id, from_username, to_username, content, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM private_messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC LIMIT 100",
                [convId, after]
            );
            msgs = rows;
        }
        const [readRow] = await pool.query(
            'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
            [req.user.username, convId]
        );
        const lastReadId = readRow.length > 0 ? readRow[0].last_read_id : 0;
        res.json({ success: true, data: msgs, lastReadId });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});
};
