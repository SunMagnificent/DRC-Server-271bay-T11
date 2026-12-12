/*
 * 从 server.js 行 221-294 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerAdminWs() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { verifyToken } = require('../lib/auth');
const { adminWss, adminClients, adminWatchDevices, findDeviceClient } = require('../lib/ws-registry');

module.exports = function registerAdminWs() {
/**
 * 通知设备停掉实时屏幕。
 * 设备侧只有在收到 screen_stop 时才会结束截图任务；管理端关标签页/刷新/切走时如果不说一声，
 * 设备就会一直带着一个没人看的任务（还绑在可能已断掉的连接上），之后再也开不了实时屏幕。
 */
function forwardScreenStop(deviceId) {
    const client = findDeviceClient(deviceId);
    if (client && client.ws.readyState === 1) {
        client.ws.send(JSON.stringify({
            id: 'cmd_' + Date.now(),
            type: 'screen_stop',
            params: {},
            timestamp: Date.now()
        }));
        console.log(`[screen] screen_stop forwarded to device ${deviceId} (admin left)`);
    }
}

adminWss.on('connection', (ws, req) => {
    // 验证管理端 token
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token');
    const payload = verifyToken(token);

    if (!payload || payload.type !== 'admin') {
        ws.send(JSON.stringify({ type: 'error', message: 'Admin auth failed' }));
        ws.close(4001, 'Unauthorized');
        return;
    }

    adminClients.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    console.log(`Admin WebSocket connected, total admins: ${adminClients.size}`);

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());
            // 管理端请求 → 转发给设备
            if (msg.type === 'screen_start' || msg.type === 'screen_stop') {
                const deviceId = msg.device_id;
                if (msg.type === 'screen_start') {
                    // 同一管理端改看别的设备时，先把上一台的截图任务停掉
                    const previous = adminWatchDevices.get(ws);
                    if (previous && previous !== deviceId) forwardScreenStop(previous);
                    adminWatchDevices.set(ws, deviceId);
                } else {
                    adminWatchDevices.delete(ws);
                }
                const client = findDeviceClient(deviceId);
                if (client && client.ws.readyState === 1) {
                    client.ws.send(JSON.stringify({
                        id: 'cmd_' + Date.now(),
                        type: msg.type,
                        params: {},
                        timestamp: Date.now()
                    }));
                    console.log(`[screen] ${msg.type} forwarded to device ${deviceId}`);
                } else {
                    ws.send(JSON.stringify({
                        type: 'screen_error',
                        message: `设备 ${deviceId} 未连接或不在线`,
                        device_id: deviceId,
                        timestamp: Date.now()
                    }));
                    console.log(`[screen] ${msg.type} FAILED: device ${deviceId} not connected`);
                }
            }
        } catch (_) {}
    });

    ws.on('close', () => {
        const watching = adminWatchDevices.get(ws);
        if (watching) forwardScreenStop(watching);
        adminClients.delete(ws);
        adminWatchDevices.delete(ws);
        console.log(`Admin WebSocket disconnected, total admins: ${adminClients.size}`);
    });

    ws.on('error', () => {
        const watching = adminWatchDevices.get(ws);
        if (watching) forwardScreenStop(watching);
        adminClients.delete(ws);
        adminWatchDevices.delete(ws);
    });
});

// 30 秒心跳检测，剔除死连接（也清理管理端）
const heartbeatInterval2 = setInterval(() => {
    for (const ws of adminClients) {
        if (!ws.isAlive) {
            ws.terminate();
            adminClients.delete(ws);
        } else {
            ws.isAlive = false;
            ws.ping();
        }
    }
}, 30000).unref();   // unref 原因同上
};
