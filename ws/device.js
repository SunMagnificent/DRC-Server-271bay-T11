/*
 * 从 server.js 行 216-484 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerDeviceWs() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, isAdminUser, isGroupMember } = require('../db');
const { verifyToken } = require('../lib/auth');
const { wss, clients, adminClients, adminWatchDevices } = require('../lib/ws-registry');

module.exports = function registerDeviceWs() {
wss.on('connection', (ws, req) => {
    // 从 URL 参数取 token 进行鉴权
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    const payload = verifyToken(token);

    if (!payload || (payload.type !== 'user' && payload.type !== 'admin')) {
        ws.send(JSON.stringify({ type: 'error', message: 'Auth failed' }));
        ws.close(4001, 'Unauthorized');
        return;
    }

    ws._isAdmin = payload.type === 'admin';
    const deviceId = payload.device_id || payload.username;
    ws._deviceId = deviceId;
    ws._username = payload.username;
    // App 登录后建立 WS 时会在 URL 携带真实 ANDROID_ID（deviceId 参数）
    const urlDeviceId = url.searchParams.get('deviceId') || null;

    // 踢掉旧连接（同一设备）
    const existing = clients.get(deviceId);
    if (existing) {
        try { existing.ws.close(4000, 'Replaced by new connection'); } catch (_) {}
    }

    // 立即注册到 clients 和事件处理器，不能放在 async 之后——设备会立刻发 status 消息
    clients.set(deviceId, { ws, username: payload.username, connectedAt: Date.now(), _realDeviceId: urlDeviceId });
    console.log(`WebSocket connected: ${payload.username} (${deviceId})`);

    // 新设备登录接入即登记到 MDM 设备列表（不再依赖 App 打开时的一次性上报）
    if (urlDeviceId && !ws._isAdmin) {
        pool.query(
            `INSERT INTO mdm_devices (device_id, device_name, model, brand, android_version, host_package, last_online)
             VALUES (?, '', '', '', '', ?, ?)
             ON DUPLICATE KEY UPDATE last_online = VALUES(last_online)`,
            [urlDeviceId, 'com.drc.manager', Date.now()]
        ).catch(e => console.error('WS 设备登记失败:', e.message));
    }

    // 心跳检测
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    // 收到设备回复
    ws.on('message', async (data) => {
        try {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'status') {
                ws._lastStatus = msg;
                // 设备上报了真实 hardware device_id，据此更新 clients 映射键
                const realId = msg.device_id;
                if (realId && realId !== deviceId) {
                    clients.delete(deviceId);
                    clients.set(realId, { ws, username: payload.username, connectedAt: Date.now(), _realDeviceId: realId });
                    ws._deviceId = realId;
                    console.log(`[ws] Device map updated: ${deviceId} -> ${realId}`);
                }
                // 兼容旧客户端：status 消息里带真实设备 ID 时也登记到 MDM 列表
                if (realId) {
                    pool.query(
                        `INSERT INTO mdm_devices (device_id, device_name, model, brand, android_version, host_package, last_online)
                         VALUES (?, ?, ?, ?, ?, ?, ?)
                         ON DUPLICATE KEY UPDATE
                            device_name = VALUES(device_name), model = VALUES(model), brand = VALUES(brand),
                            android_version = VALUES(android_version), host_package = VALUES(host_package),
                            last_online = VALUES(last_online)`,
                        [realId, msg.device_name || '', msg.model || '', msg.brand || '',
                         msg.android_version || '', msg.host_package || '', Date.now()]
                    ).catch(e => console.error('WS status 设备登记失败:', e.message));
                }
                return;
            }
            // 屏幕帧中继给管理端
            if (msg.type === 'screen_frame') {
                msg.device_id = msg.device_id || ws._deviceId;
                const frameStr = JSON.stringify(msg);
                for (const aWs of adminClients) {
                    // 只转发给正在查看该设备的管理端，避免画面串台
                    if (aWs.readyState !== 1) continue;
                    if (adminWatchDevices.get(aWs) !== msg.device_id) continue;
                    try { aWs.send(frameStr); } catch (_) {}
                }
                return;
            }
            // 屏幕查看失败信息也转发给正在查看该设备的管理端
            if (msg.type === 'screen_error') {
                msg.device_id = msg.device_id || ws._deviceId;
                const errorStr = JSON.stringify(msg);
                for (const aWs of adminClients) {
                    if (aWs.readyState !== 1) continue;
                    if (adminWatchDevices.get(aWs) !== msg.device_id) continue;
                    try { aWs.send(errorStr); } catch (_) {}
                }
                return;
            }
            // 指令执行结果
            if (msg.id && msg.id.startsWith('cmd_')) {
                pool.query(
                    'INSERT INTO mdm_command_results (cmd_id, device_id, success, result, timestamp) VALUES (?, ?, ?, ?, ?)',
                    [msg.id, ws._deviceId, msg.success ? 1 : 0, msg.result || '', Date.now()]
                    ).catch(e => console.error('Save cmd result error:', e));
            }
            // 群聊消息 — 校验发送者、落库后仅向该群成员广播
            if (msg.type === 'chat_message' && msg.chat_type === 'group') {
                const gid = msg.group_id ? parseInt(msg.group_id) : null;
                if (!gid) return;
                const senderUsername = ws._username;
                if (!senderUsername) return;
                // 校验发送者确为该群成员
                const inGroup = await isGroupMember(gid, senderUsername);
                if (!inGroup) return;
                const fromUser = msg.message && (msg.message.from_username || msg.message.username);
                if (fromUser && fromUser !== senderUsername) return;
                const content = (msg.message && msg.message.content) || '';
                if (!content.trim() || content.length > 1000) return;
                // 落库
                const isAdmin = await isAdminUser(senderUsername);
                const [result] = await pool.query(
                    'INSERT INTO chat_messages (username, content, is_admin, group_id) VALUES (?, ?, ?, ?)',
                    [senderUsername, content.trim(), isAdmin, gid]
                );
                const payload = JSON.stringify({
                    type: 'chat_message',
                    chat_type: 'group',
                    group_id: gid,
                    message: {
                        id: result.insertId,
                        username: senderUsername,
                        content: content.trim(),
                        isAdmin,
                        createdAt: new Date().toISOString(),
                        isRead: false
                    },
                    timestamp: Date.now()
                });
                const [gidRows] = await pool.query('SELECT username FROM group_members WHERE group_id = ?', [gid]);
                const gidSet = new Set(gidRows.map(r => r.username));
                for (const [id, client] of clients) {
                    // 群成员 + 发送者回显 + 管理员客户端
                    if ((gidSet.has(client.username) || client.username === senderUsername || client._isAdmin) && client.ws.readyState === 1) {
                        try { client.ws.send(payload); } catch (_) {}
                    }
                }
                // 同步广播给管理端
                for (const aWs of adminClients) {
                    try { if (aWs.readyState === 1) aWs.send(payload); } catch (_) {}
                }
                return;
            }
            // 私聊消息 — 推送给发送者和接收者
            if (msg.type === 'chat_message' && msg.chat_type === 'private') {
                const fromUser = msg.message && msg.message.from_username;
                const target = msg.target;
                // 校验发送者与 WS 登录用户一致，防止伪造消息来源
                if (!fromUser || fromUser !== ws._username) return;
                if (!target || target === fromUser) return;
                // 与 HTTP 发送一致：仅好友之间允许中继
                const [fr] = await pool.query(
                    `SELECT id FROM friend_requests WHERE status = 'accepted' AND ((from_username = ? AND to_username = ?) OR (from_username = ? AND to_username = ?)) LIMIT 1`,
                    [fromUser, target, target, fromUser]
                );
                if (fr.length === 0) return;
                const targetUsers = [fromUser, target];
                for (const [id, client] of clients) {
                    if (targetUsers.includes(client.username) && client.ws.readyState === 1) {
                        try {
                            client.ws.send(JSON.stringify({
                                type: 'chat_message',
                                chat_type: 'private',
                                message: msg.message,
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                    }
                }
                return;
            }
        } catch (_) {}
    });

    ws.on('close', () => {
        const id = ws._deviceId || deviceId;
        if (clients.get(id)?.ws === ws) {
            clients.delete(id);
        }
        console.log(`WebSocket disconnected: ${ws._username || 'unknown'}`);
    });

    ws.on('error', () => {
        const id = ws._deviceId || deviceId;
        if (clients.get(id)?.ws === ws) {
            clients.delete(id);
        }
    });

    // 异步校验账号状态和密钥到期——不通过则踢出
    (async () => {
        try {
            if (payload.type === 'admin') {
                // 管理员连接：从数据库读取当前用户名，Web 端改名后旧会话自动同步
                let admin = null;
                if (payload.aid) {
                    const [rows] = await pool.query('SELECT username FROM admins WHERE id = ?', [payload.aid]);
                    admin = rows[0] || null;
                }
                if (!admin) {
                    const [rows] = await pool.query('SELECT username FROM admins WHERE username = ?', [payload.username]);
                    admin = rows[0] || null;
                }
                if (!admin) {
                    ws.close(4003, 'Admin removed');
                    return;
                }
                const currentName = admin.username;
                if (currentName !== payload.username) {
                    if (clients.get(payload.username)?.ws === ws) clients.delete(payload.username);
                    clients.set(currentName, { ws, username: currentName, connectedAt: Date.now() });
                    ws._username = currentName;
                    console.log(`[ws] Admin username synced: ${payload.username} -> ${currentName}`);
                }
                return;
            }
            const [users] = await pool.query('SELECT id, is_active FROM users WHERE username = ?', [payload.username]);
            if (users.length === 0 || !users[0].is_active) {
                console.log(`[ws] Rejected: ${payload.username} - account disabled`);
                ws.close(4003, 'Account disabled');
                return;
            }
            const [keys] = await pool.query(
                'SELECT expire_date, disabled FROM activation_keys WHERE user_id = ? AND is_used = TRUE ORDER BY used_at DESC LIMIT 1',
                [users[0].id]
            );
            if (keys.length > 0) {
                if (keys[0].disabled) {
                    console.log(`[ws] Rejected: ${payload.username} - key disabled`);
                    ws.close(4003, 'Key disabled');
                    return;
                }
                if (new Date(keys[0].expire_date) < new Date()) {
                    console.log(`[ws] Rejected: ${payload.username} - key expired`);
                    ws.close(4003, 'Key expired');
                    return;
                }
            }
        } catch (e) {
            console.error(`[ws] Account check error for ${payload.username}:`, e);
        }
    })();
});

// 30 秒心跳检测，剔除死连接
const heartbeatInterval = setInterval(() => {
    for (const [id, client] of clients) {
        if (!client.ws.isAlive) {
            client.ws.terminate();
            clients.delete(id);
        } else {
            client.ws.isAlive = false;
            client.ws.ping();
            // 已连接设备每 30 秒刷新 MDM 在线时间（WS 即心跳）
            if (client._realDeviceId) {
                pool.query(
                    'UPDATE mdm_devices SET last_online = ? WHERE device_id = ?',
                    [Date.now(), client._realDeviceId]
                ).catch(() => {});
            }
        }
    }
}, 30000).unref();   // unref：生产环境由 HTTP server 保持事件循环，同时让本模块可被 require 而不阻止进程退出（测试需要）
};
