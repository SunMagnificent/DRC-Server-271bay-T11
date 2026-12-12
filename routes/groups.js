/*
 * 从 server.js 行 149-498 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerGroupsApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const {
    pool,
    conversationId,
    ensureAdminsInAllGroups,
    getGroupMemberLimit,
    getMyGroupIds,
    isAdminUser,
    isGroupMember,
    isGroupOwner
} = require('../db');
const { requireUser } = require('../lib/auth');
const { clients, adminClients } = require('../lib/ws-registry');

module.exports = function registerGroupsApi(app) {
app.get('/api/groups', requireUser, async (req, res) => {
    try {
        const username = req.user.username;
        const [rows] = await pool.query(
            `SELECT g.id, g.name, g.description, g.avatar_color, g.owner_username, g.is_default,
                    (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                    (SELECT COUNT(*) FROM chat_messages c WHERE c.group_id = g.id AND c.id > IFNULL((SELECT last_read_id FROM user_chat_read u WHERE u.username = ? AND u.chat_type = CONCAT('group:', g.id)), 0)) AS unread_count,
                    (SELECT content FROM chat_messages c WHERE c.group_id = g.id ORDER BY c.id DESC LIMIT 1) AS last_message,
                    (SELECT created_at FROM chat_messages c WHERE c.group_id = g.id ORDER BY c.id DESC LIMIT 1) AS last_time
             FROM group_members gm
             JOIN \`groups\` g ON g.id = gm.group_id
             WHERE gm.username = ?
             ORDER BY g.is_default DESC, g.id ASC`,
            [username, username]
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        console.error('groups error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 全部群列表（管理员）
app.get('/api/groups/all', requireUser, async (req, res) => {
    try {
        const isAdmin = await isAdminUser(req.user.username);
        if (!isAdmin) return res.json({ success: false, message: '无权限' });
        const [rows] = await pool.query(
            `SELECT g.id, g.name, g.description, g.avatar_color, g.owner_username, g.is_default,
                    (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                    (SELECT COUNT(*) FROM chat_messages c WHERE c.group_id = g.id) AS msg_count
             FROM \`groups\` g ORDER BY g.id ASC`
        );
        res.json({ success: true, data: rows });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 建群
app.post('/api/groups', requireUser, async (req, res) => {
    try {
        const { name, description = '' } = req.body;
        if (!name || !name.trim()) return res.json({ success: false, message: '群名不能为空' });
        if (name.length > 50) return res.json({ success: false, message: '群名过长' });
        const isAdmin = await isAdminUser(req.user.username);
        const memberLimit = isAdmin ? 500 : 20;
        const [r] = await pool.query(
            'INSERT INTO `groups` (name, description, avatar_color, owner_username, is_default) VALUES (?, ?, ?, ?, FALSE)',
            [name.trim(), description.trim(), '#34C759', req.user.username]
        );
        await pool.query(
            'INSERT INTO group_members (group_id, username, role) VALUES (?, ?, ?)',
            [r.insertId, req.user.username, 'owner']
        );
        // 新建群后自动把平台管理员加入（管理员在全部群可见）
        await ensureAdminsInAllGroups();
        res.json({ success: true, data: { id: r.insertId, member_limit: memberLimit } });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 加入群
app.post('/api/groups/:id/join', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const [g] = await pool.query('SELECT id FROM `groups` WHERE id = ?', [gid]);
        if (g.length === 0) return res.json({ success: false, message: '群不存在' });
        const limit = await getGroupMemberLimit(gid);
        if (limit !== null) {
            const [[cnt]] = await pool.query('SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?', [gid]);
            if (cnt.c >= limit) return res.json({ success: false, message: '群成员已达上限' });
        }
        await pool.query('INSERT IGNORE INTO group_members (group_id, username, role) VALUES (?, ?, ?)', [gid, req.user.username, 'member']);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 退群（默认群禁退）
app.post('/api/groups/:id/leave', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const [g] = await pool.query('SELECT is_default FROM `groups` WHERE id = ?', [gid]);
        if (g.length === 0) return res.json({ success: false, message: '群不存在' });
        if (g[0].is_default) return res.json({ success: false, message: '默认群不可退出' });
        await pool.query('DELETE FROM group_members WHERE group_id = ? AND username = ?', [gid, req.user.username]);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 群成员列表（群成员或管理员）
app.get('/api/groups/:id/members', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const username = req.user.username;
        const isAdmin = await isAdminUser(username);
        const inGroup = await isGroupMember(gid, username);
        if (!inGroup && !isAdmin) return res.status(403).json({ success: false, message: '无权限' });
        const [members] = await pool.query(
            "SELECT username, role, label_text, label_color, joined_at FROM group_members WHERE group_id = ? ORDER BY role = 'owner' DESC, joined_at ASC",
            [gid]
        );
        const [meRow] = await pool.query(
            'SELECT role FROM group_members WHERE group_id = ? AND username = ?',
            [gid, username]
        );
        const myRole = meRow.length > 0 ? meRow[0].role : null;
        const isOwner = myRole === 'owner';
        const isAdminRole = myRole === 'admin';
        res.json({
            success: true,
            data: members,
            permissions: {
                canManageLabels: isOwner || isAdmin,
                canManageMembers: isOwner || isAdmin || isAdminRole,
                isOwner,
                isPlatformAdmin: isAdmin
            }
        });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 邀请成员入群（owner/admin 或管理员）
app.post('/api/groups/:id/members', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const username = req.user.username;
        const isAdmin = await isAdminUser(username);
        const isOwner = await isGroupOwner(gid, username);
        const [r1] = await pool.query('SELECT role FROM group_members WHERE group_id = ? AND username = ?', [gid, username]);
        const isAdminRole = r1.length > 0 && r1[0].role === 'admin';
        if (!isAdmin && !isOwner && !isAdminRole) return res.status(403).json({ success: false, message: '无权限' });
        const { usernames = [] } = req.body;
        const uniqueNames = [...new Set(usernames.filter(u => typeof u === 'string' && u.trim().length > 0))];
        const limit = await getGroupMemberLimit(gid);
        if (limit !== null) {
            const [[cnt]] = await pool.query('SELECT COUNT(*) AS c FROM group_members WHERE group_id = ?', [gid]);
            if (cnt.c + uniqueNames.length > limit) return res.json({ success: false, message: '超出群成员上限' });
        }
        for (const uname of uniqueNames) {
            await pool.query('INSERT IGNORE INTO group_members (group_id, username, role) VALUES (?, ?, ?)', [gid, uname, 'member']);
        }
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 踢人（owner/admin 或管理员）
app.delete('/api/groups/:id/members/:username', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const username = req.user.username;
        const target = req.params.username;
        const isAdmin = await isAdminUser(username);
        const isOwner = await isGroupOwner(gid, username);
        const [g] = await pool.query('SELECT owner_username FROM `groups` WHERE id = ?', [gid]);
        if (g.length === 0) return res.json({ success: false, message: '群不存在' });
        if (g[0].owner_username === target) return res.json({ success: false, message: '不能移除群主' });
        const [r2] = await pool.query('SELECT role FROM group_members WHERE group_id = ? AND username = ?', [gid, username]);
        const isAdminRole = r2.length > 0 && r2[0].role === 'admin';
        if (!isAdmin && !isOwner && !isAdminRole) return res.status(403).json({ success: false, message: '无权限' });
        await pool.query('DELETE FROM group_members WHERE group_id = ? AND username = ?', [gid, target]);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 改群信息（owner/admin 或管理员）
app.patch('/api/groups/:id', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const username = req.user.username;
        const isAdmin = await isAdminUser(username);
        const isOwner = await isGroupOwner(gid, username);
        const [r3] = await pool.query('SELECT role FROM group_members WHERE group_id = ? AND username = ?', [gid, username]);
        const isAdminRole = r3.length > 0 && r3[0].role === 'admin';
        if (!isAdmin && !isOwner && !isAdminRole) return res.status(403).json({ success: false, message: '无权限' });
        const { name, description, avatar_color } = req.body;
        const fields = [];
        const values = [];
        if (name !== undefined) { fields.push('name = ?'); values.push(String(name).trim().substring(0, 50)); }
        if (description !== undefined) { fields.push('description = ?'); values.push(String(description).trim().substring(0, 500)); }
        if (avatar_color !== undefined) { fields.push('avatar_color = ?'); values.push(String(avatar_color).substring(0, 20)); }
        if (fields.length === 0) return res.json({ success: false, message: '无修改内容' });
        values.push(gid);
        await pool.query(`UPDATE \`groups\` SET ${fields.join(', ')} WHERE id = ?`, values);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 设置成员角色/标签（仅 owner 或管理员）
app.patch('/api/groups/:id/members/:username', requireUser, async (req, res) => {
    try {
        const gid = parseInt(req.params.id);
        const username = req.user.username;
        const target = req.params.username;
        const isAdmin = await isAdminUser(username);
        const isOwner = await isGroupOwner(gid, username);
        // 标签与角色仅允许群主或平台管理员修改，群管理员保留邀请/踢人/改名权限
        if (!isAdmin && !isOwner) return res.status(403).json({ success: false, message: '仅群主或系统管理员可设置标签' });
        const { role, label_text, label_color } = req.body;
        const fields = [];
        const values = [];
        if (role !== undefined) {
            if (!['admin', 'member'].includes(role)) return res.json({ success: false, message: '角色不合法' });
            fields.push('role = ?'); values.push(role);
        }
        if (label_text !== undefined) {
            const text = String(label_text).trim();
            if (text === '') {
                // 清空文字时同步清空颜色，避免残留半成品标签
                fields.push('label_text = ?'); values.push(null);
                fields.push('label_color = ?'); values.push(null);
            } else {
                fields.push('label_text = ?'); values.push(text.substring(0, 20));
                const color = label_color === undefined || label_color === '' || label_color === null ? '#2B6ED7' : String(label_color);
                if (!/^#[0-9a-fA-F]{6}$/.test(color)) return res.json({ success: false, message: '颜色格式不正确' });
                fields.push('label_color = ?'); values.push(color);
            }
        } else if (label_color !== undefined) {
            const color = label_color === '' || label_color === null ? null : String(label_color);
            if (color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) return res.json({ success: false, message: '颜色格式不正确' });
            fields.push('label_color = ?'); values.push(color);
        }
        if (fields.length === 0) return res.json({ success: false, message: '无修改内容' });
        const [g] = await pool.query('SELECT owner_username FROM `groups` WHERE id = ?', [gid]);
        if (g.length === 0) return res.json({ success: false, message: '群不存在' });
        if (g[0].owner_username === target && role !== undefined) return res.status(403).json({ success: false, message: '不能修改群主角色' });
        values.push(gid, target);
        await pool.query(`UPDATE group_members SET ${fields.join(', ')} WHERE group_id = ? AND username = ?`, values);
        const [updatedRow] = await pool.query(
            'SELECT role, label_text, label_color FROM group_members WHERE group_id = ? AND username = ?',
            [gid, target]
        );
        const updated = updatedRow.length > 0 ? updatedRow[0] : { role: null, label_text: null, label_color: null };
        const labelPayload = JSON.stringify({
            type: 'label_update',
            group_id: gid,
            username: target,
            role: updated.role,
            label_text: updated.label_text,
            label_color: updated.label_color,
            timestamp: Date.now()
        });
        const [memberRows] = await pool.query('SELECT username FROM group_members WHERE group_id = ?', [gid]);
        const memberSet = new Set(memberRows.map(r => r.username));
        for (const [, client] of clients) {
            if (memberSet.has(client.username) && client.ws.readyState === 1) {
                try { client.ws.send(labelPayload); } catch (_) {}
            }
        }
        for (const aWs of adminClients) {
            try { if (aWs.readyState === 1) aWs.send(labelPayload); } catch (_) {}
        }
        res.json({ success: true, data: updated });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// ─── 对话列表（Telegram 风格聚合） ───
app.get('/api/conversations', requireUser, async (req, res) => {
    try {
        const username = req.user.username;
        const conversations = [];

        // 1. 群聊：遍历我加入的每个群（管理员可见所有群）
        const isAdminConv = await isAdminUser(username);
        const myGroups = isAdminConv
            ? (await pool.query('SELECT id FROM `groups` ORDER BY id ASC'))[0].map(r => r.id)
            : await getMyGroupIds(username);
        for (const gid of myGroups) {
            const [grows] = await pool.query(
                'SELECT id, name, avatar_color, is_default FROM `groups` WHERE id = ?',
                [gid]
            );
            if (grows.length === 0) continue;
            const g = grows[0];
            const chatType = 'group:' + gid;
            const [lastMsg] = await pool.query(
                'SELECT username, content, created_at, message_type FROM chat_messages WHERE group_id = ? ORDER BY id DESC LIMIT 1',
                [gid]
            );
            const [readRow] = await pool.query(
                'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
                [username, chatType]
            );
            const groupLastRead = readRow.length > 0 ? readRow[0].last_read_id : 0;
            const [[unread]] = await pool.query(
                'SELECT COUNT(*) AS c FROM chat_messages WHERE group_id = ? AND id > ?',
                [gid, groupLastRead]
            );
            conversations.push({
                id: 'group:' + gid,
                title: g.name,
                avatar: g.name.charAt(0).toUpperCase(),
                last_message: lastMsg.length > 0 ? (lastMsg[0].username + ': ' + (lastMsg[0].message_type === 'image' ? '[图片]' : lastMsg[0].message_type === 'audio' ? '[音乐]' : lastMsg[0].content)) : '',
                last_time: lastMsg.length > 0 ? lastMsg[0].created_at : '',
                unread_count: unread.c,
                is_group: true
            });
        }

        // 2. 好友私聊：每个有好往来往的好友取最后一条私聊消息
        const [privates] = await pool.query(
            `SELECT 
                CASE WHEN from_username = ? THEN to_username ELSE from_username END AS peer,
                MAX(id) AS last_msg_id
             FROM private_messages
             WHERE from_username = ? OR to_username = ?
             GROUP BY peer`,
            [username, username, username]
        );

        for (const pv of privates) {
            const peer = pv.peer;
            const convId = conversationId(username, peer);
            const [msgs] = await pool.query(
                'SELECT id, content, created_at, from_username, message_type FROM private_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1',
                [convId]
            );
            const [readRow] = await pool.query(
                'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
                [username, convId]
            );
            const lastReadId = readRow.length > 0 ? readRow[0].last_read_id : 0;
            const [[unread]] = await pool.query(
                'SELECT COUNT(*) AS c FROM private_messages WHERE conversation_id = ? AND id > ? AND from_username != ?',
                [convId, lastReadId, username]
            );

            if (msgs.length > 0) {
                conversations.push({
                    id: 'private:' + peer,
                    title: peer,
                    avatar: peer.charAt(0).toUpperCase(),
                    last_message: (msgs[0].from_username === username ? '我: ' : '') + (msgs[0].message_type === 'image' ? '[图片]' : msgs[0].message_type === 'audio' ? '[音乐]' : msgs[0].content),
                    last_time: msgs[0].created_at,
                    unread_count: unread.c,
                    is_group: false
                });
            }
        }

        // 按最后消息时间降序
        conversations.sort((a, b) => {
            if (!a.last_time) return 1;
            if (!b.last_time) return -1;
            return new Date(b.last_time) - new Date(a.last_time);
        });

        res.json({ success: true, data: conversations });
    } catch (e) {
        console.error('conversations error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});
};
