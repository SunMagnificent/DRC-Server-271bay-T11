/*
 * 从 server.js 行 64-88 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * 本模块是 lib 模块：顶层声明即对外 API（见文件末尾的 module.exports）。
 * ⚠️ 若其中包含基于 __dirname 的路径，__dirname 现在指向 DRCServer/lib，
 *    必须改成 path.join(__dirname, '..', ...) 才是原先的目录。
 */
const WebSocket = require('ws');

const clients = new Map();
const wss = new WebSocket.Server({ noServer: true });
const adminWss = new WebSocket.Server({ noServer: true });
const adminClients = new Set();  // 管理端 WebSocket 连接集合
const adminWatchDevices = new Map(); // 管理端 ws -> 正在查看的设备 device_id

// 管理端页面通常用真实 ANDROID_ID 找设备，但连接池 key 可能是用户名，这里做兼容解析
function findDeviceClient(deviceId) {
    if (clients.has(deviceId)) return clients.get(deviceId);
    for (const [, client] of clients) {
        if (client._realDeviceId === deviceId || client.ws._deviceId === deviceId) return client;
    }
    return null;
}

// 强制断开某用户的所有 WebSocket 连接
function disconnectUser(username) {
    for (const [id, client] of clients) {
        if (client.username === username) {
            try { client.ws.close(4003, 'Account disabled or key expired'); } catch (_) {}
            clients.delete(id);
            console.log(`[disconnect] Kicked: ${username} (${id})`);
        }
    }
}

function sendToUsername(username, payload) {
    let sent = false;
    for (const client of clients.values()) {
        if (client.username !== username || client.ws.readyState !== WebSocket.OPEN) continue;
        try { client.ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload)); sent = true; } catch (_) {}
    }
    return sent;
}

function onlineUsernames() {
    return Array.from(new Set(Array.from(clients.values()).filter((client) => client.ws.readyState === WebSocket.OPEN && client.username).map((client) => client.username)));
}

module.exports = {
    adminClients,
    adminWatchDevices,
    adminWss,
    clients,
    disconnectUser,
    findDeviceClient,
    onlineUsernames,
    sendToUsername,
    wss
};
