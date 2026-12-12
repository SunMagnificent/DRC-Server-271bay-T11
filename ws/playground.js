const WebSocket = require('ws');
const { verifyToken } = require('../lib/auth');

const playgroundWss = new WebSocket.Server({ noServer: true });
const rooms = new Map();
const RELAY_TYPES = new Set(['offer', 'answer', 'candidate', 'data', 'peer_ready', 'peer_left']);

function send(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify(payload)); } catch (_) {}
    }
}

function relay(room, source, payload) {
    for (const peer of room.clients) {
        if (peer !== source) send(peer, payload);
    }
}

function registerPlaygroundWs() {
    playgroundWss.on('connection', (ws, req) => {
        const url = new URL(req.url, `http://${req.headers.host}`);
        const payload = verifyToken(url.searchParams.get('token'));
        const roomId = String(url.searchParams.get('room') || '').toUpperCase();
        const role = url.searchParams.get('role') === 'guest' ? 'guest' : 'host';
        if (!payload || payload.type !== 'playground' || !/^[A-Z0-9]{6,16}$/.test(roomId)) {
            send(ws, { type: 'error', message: '信令授权失败' });
            ws.close(4001, 'Unauthorized');
            return;
        }
        let room = rooms.get(roomId);
        if (!room) {
            room = { clients: [], roles: new Map() };
            rooms.set(roomId, room);
        }
        if (room.clients.length >= 2 || room.roles.has(role)) {
            send(ws, { type: 'error', message: '房间已满' });
            ws.close(4009, 'Room full');
            return;
        }
        ws._playgroundRoom = roomId;
        ws._playgroundRole = role;
        ws._playgroundUser = payload.username;
        room.clients.push(ws);
        room.roles.set(role, ws);
        send(ws, { type: 'connected', room: roomId, role });
        if (room.clients.length === 2) {
            const host = room.roles.get('host');
            const guest = room.roles.get('guest');
            send(host, { type: 'peer_joined', role: 'guest', username: payload.username });
            send(guest, { type: 'peer_joined', role: 'host' });
        }

        ws.on('message', (data) => {
            try {
                const message = JSON.parse(data.toString());
                if (!message || !RELAY_TYPES.has(message.type)) return;
                relay(room, ws, { type: message.type, payload: message.payload || null });
            } catch (_) {}
        });

        const leave = () => {
            if (!room.clients.includes(ws)) return;
            room.clients = room.clients.filter((client) => client !== ws);
            room.roles.delete(role);
            relay(room, ws, { type: 'peer_left' });
            if (room.clients.length === 0) rooms.delete(roomId);
        };
        ws.on('close', leave);
        ws.on('error', leave);
    });
}

module.exports = { playgroundWss, registerPlaygroundWs };
