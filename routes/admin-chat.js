/*
 * 从 server.js 行 1749-1875 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 register(app) 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系），
 * 因此不要随意调整调用位置。
 */
const { pool, conversationId, ensureDefaultGroup } = require('../db');
const { clients, adminClients } = require('../lib/ws-registry');
const { requireAdminSession } = require('../lib/mdm-helpers');

module.exports = function registerAdminChat(app) {
app.get('/admin/chat', requireAdminSession, (req, res) => {
    res.render('admin/chat', { username: req.session.adminUsername });
});

app.get('/admin/groups', requireAdminSession, (req, res) => {
    res.render('admin/groups', { username: req.session.adminUsername });
});

app.post('/admin/chat/send', requireAdminSession, async (req, res) => {
    try {
        const { content, group_id, target } = req.body;
        if (!content || !content.trim()) return res.json({ success: false, message: '消息不能为空' });
        const text = content.trim().substring(0, 1000);

        // 私聊：管理员可直接给任意用户发私聊（Web 后台私聊回复）
        if (target && String(target).trim()) {
            const toUsername = String(target).trim();
            const [urows] = await pool.query('SELECT username FROM users WHERE username = ?', [toUsername]);
            if (urows.length === 0 && toUsername !== req.session.adminUsername) {
                return res.json({ success: false, message: '用户不存在' });
            }
            const convId = conversationId(req.session.adminUsername, toUsername);
            const [pResult] = await pool.query(
                'INSERT INTO private_messages (from_username, to_username, conversation_id, content) VALUES (?, ?, ?, ?)',
                [req.session.adminUsername, toUsername, convId, text]
            );
            const privPayload = JSON.stringify({
                type: 'chat_message',
                chat_type: 'private',
                target: toUsername,
                message: {
                    id: pResult.insertId,
                    username: req.session.adminUsername,
                    content: text,
                    isAdmin: true,
                    createdAt: new Date().toISOString(),
                    isRead: false
                },
                timestamp: Date.now()
            });
            for (const [id, client] of clients) {
                if ((client.username === req.session.adminUsername || client.username === toUsername) && client.ws.readyState === 1) {
                    try { client.ws.send(privPayload); } catch (_) {}
                }
            }
            for (const aWs of adminClients) {
                try { if (aWs.readyState === 1) aWs.send(privPayload); } catch (_) {}
            }
            // 给接收方推未读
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
                                    private_unread: { [req.session.adminUsername]: unread.c },
                                    timestamp: Date.now()
                                }));
                            } catch (_) {}
                        }
                    }
                } catch (_) {}
            })();
            return res.json({ success: true, message: '已发送' });
        }

        let groupId;
        if (group_id !== undefined && group_id !== null && group_id !== '') {
            groupId = parseInt(group_id);
            if (!Number.isInteger(groupId) || groupId <= 0) {
                return res.json({ success: false, message: '无效的群组ID' });
            }
        } else {
            groupId = await ensureDefaultGroup();
        }
        const [result] = await pool.query('INSERT INTO chat_messages (username, content, is_admin, group_id) VALUES (?, ?, TRUE, ?)',
            [req.session.adminUsername, text, groupId]);
        // 实时广播给群成员与管理端
        const payload = JSON.stringify({
            type: 'chat_message',
            chat_type: 'group',
            group_id: groupId,
            message: {
                id: result.insertId,
                username: req.session.adminUsername,
                content: text,
                isAdmin: true,
                createdAt: new Date().toISOString(),
                isRead: false
            },
            timestamp: Date.now()
        });
        const [gidRows] = await pool.query('SELECT username FROM group_members WHERE group_id = ?', [groupId]);
        const gidSet = new Set(gidRows.map(r => r.username));
        for (const [id, client] of clients) {
            if (gidSet.has(client.username) && client.ws.readyState === 1) {
                try { client.ws.send(payload); } catch (_) {}
            }
        }
        for (const aWs of adminClients) {
            try { if (aWs.readyState === 1) aWs.send(payload); } catch (_) {}
        }
        res.json({ success: true, message: '已发送' });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

app.get('/admin/chat/poll', requireAdminSession, async (req, res) => {
    try {
        const after = parseInt(req.query.after) || 0;
        const [msgs] = await pool.query(
            'SELECT id, username, content, is_admin, created_at FROM chat_messages WHERE id > ? ORDER BY id ASC LIMIT 100',
            [after]
        );
        res.json({ success: true, data: msgs });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});
};
