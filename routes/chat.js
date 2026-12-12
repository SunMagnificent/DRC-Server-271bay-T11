/*
 * 从 server.js 行 133-388 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerChatApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, conversationId, ensureDefaultGroup, isAdminUser, isGroupMember } = require('../db');
const { requireUser } = require('../lib/auth');
const { clients, adminClients } = require('../lib/ws-registry');

module.exports = function registerChatApi(app) {
app.post('/api/chat/send', requireUser, async (req, res) => {
    try {
        const { content, group_id } = req.body;
        if (!content || content.trim().length === 0) {
            return res.json({ success: false, message: '消息不能为空' });
        }
        if (content.length > 1000) {
            return res.json({ success: false, message: '消息太长' });
        }
        
        // 检查是否是管理员
        const isAdmin = await isAdminUser(req.user.username);

        // 确定目标群并校验群成员
        let targetGroupId = null;
        if (group_id) {
            const gid = parseInt(group_id);
            const inGroup = await isGroupMember(gid, req.user.username);
            // 管理员可向任意群发言（与 Web 管理端一致）
            if (!inGroup && !isAdmin) return res.json({ success: false, message: '不在该群中' });
            targetGroupId = gid;
        } else {
            targetGroupId = await ensureDefaultGroup();
        }

        const [result] = await pool.query(
            'INSERT INTO chat_messages (username, content, is_admin, group_id) VALUES (?, ?, ?, ?)',
            [req.user.username, content.trim(), isAdmin, targetGroupId]
        );

        // 群消息回显广播，只发给该群成员
        const groupPayload = JSON.stringify({
            type: 'chat_message',
            chat_type: 'group',
            group_id: targetGroupId,
            message: {
                id: result.insertId,
                username: req.user.username,
                content: content.trim(),
                isAdmin,
                createdAt: new Date().toISOString(),
                isRead: false
            },
            timestamp: Date.now()
        });
        const [gidRows] = await pool.query('SELECT username FROM group_members WHERE group_id = ?', [targetGroupId]);
        const gidSet = new Set(gidRows.map(r => r.username));
        for (const [id, client] of clients) {
            // 群成员 + 发送者回显 + 管理员客户端（App 管理员登录后可实时收消息）
            if ((gidSet.has(client.username) || client.username === req.user.username || client._isAdmin) && client.ws.readyState === 1) {
                try { client.ws.send(groupPayload); } catch (_) {}
            }
        }

        // 同步广播给管理端（管理台实时查看群聊）
        for (const aWs of adminClients) {
            try { if (aWs.readyState === 1) aWs.send(groupPayload); } catch (_) {}
        }

        // 广播未读更新给该群其他在线成员（fire-and-forget）
        (async () => {
            try {
                for (const [id, client] of clients) {
                    if (client.username !== req.user.username && gidSet.has(client.username) && client.ws.readyState === 1) {
                        const [readRow] = await pool.query(
                            'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
                            [client.username, 'group:' + targetGroupId]
                        );
                        const lastReadId = readRow.length > 0 ? readRow[0].last_read_id : 0;
                        const [[unread]] = await pool.query(
                            'SELECT COUNT(*) AS c FROM chat_messages WHERE group_id = ? AND id > ?',
                            [targetGroupId, lastReadId]
                        );
                        try {
                            client.ws.send(JSON.stringify({
                                type: 'unread_update',
                                group_unread: { [String(targetGroupId)]: unread.c },
                                private_unread: {},
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                    }
                }
                // 未读更新同步广播给管理端
                const [adminReadRow] = await pool.query(
                    'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
                    [req.user.username, 'group:' + targetGroupId]
                );
                const adminLastRead = adminReadRow.length > 0 ? adminReadRow[0].last_read_id : 0;
                const [[adminUnread]] = await pool.query(
                    'SELECT COUNT(*) AS c FROM chat_messages WHERE group_id = ? AND id > ?',
                    [targetGroupId, adminLastRead]
                );
                for (const aWs of adminClients) {
                    try {
                        if (aWs.readyState === 1) aWs.send(JSON.stringify({
                            type: 'unread_update',
                            group_unread: { [String(targetGroupId)]: adminUnread.c },
                            private_unread: {},
                            timestamp: Date.now()
                        }));
                    } catch (_) {}
                }
            } catch (_) {}
        })();

        res.json({
            success: true,
            data: { id: result.insertId, username: req.user.username, content: content.trim(), isAdmin }
        });
    } catch (error) {
        console.error('发送消息错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 撤回消息（本人、群主/群管理员、平台管理员均可）；
// 软删除：保留行以便双方渲染"消息已撤回"，媒体文件由 server.js 的清理任务回收
app.post('/api/chat/message-delete', requireUser, async (req, res) => {
    try {
        const { messageId, group_id } = req.body;
        const mid = parseInt(messageId);
        if (!mid) return res.json({ success: false, message: '缺少参数' });
        const groupId = group_id ? parseInt(group_id) : await ensureDefaultGroup();
        const [rows] = await pool.query(
            'SELECT username, deleted_at FROM chat_messages WHERE id = ? AND group_id = ?',
            [mid, groupId]
        );
        if (rows.length === 0) return res.json({ success: false, message: '消息不存在' });
        // 已撤回的消息重复点撤回按成功处理（多端同时操作不该报错）
        if (rows[0].deleted_at) return res.json({ success: true, data: { id: mid, alreadyDeleted: true } });

        const isAdmin = await isAdminUser(req.user.username);
        let canDelete = isAdmin || rows[0].username === req.user.username;
        if (!canDelete) {
            // 群主 / 群管理员可以撤回群内他人消息
            const [roleRows] = await pool.query(
                'SELECT role FROM group_members WHERE group_id = ? AND username = ?',
                [groupId, req.user.username]
            );
            canDelete = roleRows.length > 0 && (roleRows[0].role === 'owner' || roleRows[0].role === 'admin');
        }
        if (!canDelete) return res.json({ success: false, message: '只能撤回自己的消息' });

        await pool.query(
            'UPDATE chat_messages SET deleted_at = NOW(), deleted_by = ? WHERE id = ? AND deleted_at IS NULL',
            [req.user.username, mid]
        );

        // 广播撤回事件：与该消息原本的可见范围一致（群成员 + 发送者回显 + 管理员）
        const payload = JSON.stringify({
            type: 'message_deleted',
            chat_type: 'group',
            group_id: groupId,
            messageId: mid,
            deletedBy: req.user.username,
            timestamp: Date.now()
        });
        const [gidRows] = await pool.query('SELECT username FROM group_members WHERE group_id = ?', [groupId]);
        const gidSet = new Set(gidRows.map(r => r.username));
        for (const [id, client] of clients) {
            if ((gidSet.has(client.username) || client.username === req.user.username || client._isAdmin) && client.ws.readyState === 1) {
                try { client.ws.send(payload); } catch (_) {}
            }
        }
        for (const aWs of adminClients) {
            try { if (aWs.readyState === 1) aWs.send(payload); } catch (_) {}
        }

        res.json({ success: true, data: { id: mid } });
    } catch (error) {
        console.error('撤回消息错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 获取消息（轮询）
app.get('/api/chat/messages', requireUser, async (req, res) => {
    try {
        const after = parseInt(req.query.after) || 0;
        const before = parseInt(req.query.before) || 0;
        const groupId = req.query.group_id ? parseInt(req.query.group_id) : await ensureDefaultGroup();
        const inGroup = await isGroupMember(groupId, req.user.username);
        const isAdmin = await isAdminUser(req.user.username);
        if (!inGroup && !isAdmin) return res.status(403).json({ success: false, message: '无权限' });
        const latest = req.query.latest === '1' || req.query.latest === 'true';
        let messages;
        if (latest) {
            const [rows] = await pool.query(
                "SELECT id, username, content, is_admin, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM chat_messages WHERE group_id = ? ORDER BY id DESC LIMIT ?",
                [groupId, 100]
            );
            messages = rows.reverse();
        } else if (before > 0) {
            const [rows] = await pool.query(
                "SELECT id, username, content, is_admin, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM chat_messages WHERE group_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
                [groupId, before, 100]
            );
            messages = rows.reverse();
        } else {
            const [rows] = await pool.query(
                "SELECT id, username, content, is_admin, created_at, message_type, deleted_at, image_expires_at, audio_expires_at, CASE WHEN image_file IS NULL THEN NULL ELSE CONCAT('/api/chat/images/', image_file) END AS image_url, CASE WHEN audio_file IS NULL THEN NULL ELSE CONCAT('/api/chat/audios/', audio_file) END AS audio_url, audio_size, audio_name FROM chat_messages WHERE group_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
                [groupId, after, 100]
            );
            messages = rows;
        }
        messages.forEach(m => { m.is_admin = !!m.is_admin; });
        const [readRow] = await pool.query(
            'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
            [req.user.username, 'group:' + groupId]
        );
        const lastReadId = readRow.length > 0 ? readRow[0].last_read_id : 0;
        res.json({ success: true, data: messages, lastReadId });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 标记群聊已读
app.post('/api/chat/mark-read', requireUser, async (req, res) => {
    try {
        const { lastReadId, group_id } = req.body;
        if (!lastReadId) return res.json({ success: false, message: '缺少参数' });
        const groupId = group_id ? parseInt(group_id) : await ensureDefaultGroup();
        const chatType = 'group:' + groupId;
        await pool.query(
            'INSERT INTO user_chat_read (username, chat_type, last_read_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, VALUES(last_read_id))',
            [req.user.username, chatType, lastReadId]
        );
        // 推送群未读归零给本人
        (async () => {
            try {
                for (const [id, client] of clients) {
                    if (client.username === req.user.username && client.ws.readyState === 1) {
                        try {
                            client.ws.send(JSON.stringify({
                                type: 'unread_update',
                                group_unread: { [String(groupId)]: 0 },
                                private_unread: {},
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                    }
                }
            } catch (_) {}
        })();
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

// 标记私聊已读
app.post('/api/chat/private/mark-read', requireUser, async (req, res) => {
    try {
        const { targetUser, lastReadId } = req.body;
        const lid = parseInt(lastReadId) || 0;
        if (lid <= 0 || !targetUser) return res.json({ success: false, message: 'Invalid params' });
        const convId = conversationId(req.user.username, targetUser);
        await pool.query(
            'INSERT INTO user_chat_read (username, chat_type, last_read_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, ?)',
            [req.user.username, convId, lid, lid]
        );
        // 推送私聊未读归零给本人
        (async () => {
            try {
                for (const [id, client] of clients) {
                    if (client.username === req.user.username && client.ws.readyState === 1) {
                        try {
                            client.ws.send(JSON.stringify({
                                type: 'unread_update',
                                group_unread: {},
                                private_unread: { [targetUser]: 0 },
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                    }
                }
            } catch (_) {}
        })();
        res.json({ success: true });
    } catch (e) {
        console.error('private mark-read error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 获取未读群聊数
app.get('/api/chat/unread-group', requireUser, async (req, res) => {
    try {
        const groupId = await ensureDefaultGroup();
        const chatType = 'group:' + groupId;
        const [rows] = await pool.query(
            'SELECT last_read_id FROM user_chat_read WHERE username = ? AND chat_type = ?',
            [req.user.username, chatType]
        );
        const lastReadId = rows.length > 0 ? rows[0].last_read_id : 0;
        const [countRows] = await pool.query(
            'SELECT COUNT(*) AS cnt FROM chat_messages WHERE group_id = ? AND id > ?',
            [groupId, lastReadId]
        );
        res.json({ success: true, data: { unread: countRows[0].cnt, lastReadId } });
    } catch (e) {
        console.error('unread-group error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 获取所有用户名列表（供聊天用）
app.get('/api/chat/users', requireUser, async (req, res) => {
    try {
        const [users] = await pool.query('SELECT username FROM users ORDER BY username');
        const [admins] = await pool.query('SELECT username FROM admins');
        const adminSet = new Set(admins.map(a => a.username));
        const list = users.map(u => ({ username: u.username, isAdmin: adminSet.has(u.username) }));
        res.json({ success: true, data: list });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});
};
