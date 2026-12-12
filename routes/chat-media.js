/*
 * 从 server.js 行 94-200 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerChatMedia() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { pool, isAdminUser, isGroupMember, conversationId } = require('../db');
const { requireUser } = require('../lib/auth');
const { clients, adminClients } = require('../lib/ws-registry');
const {
    CHAT_IMAGE_DIR,
    CHAT_AUDIO_DIR,
    CHAT_IMAGE_MAX_BYTES,
    CHAT_IMAGE_TYPES,
    imageMessagePayload
} = require('../lib/chat-media');
const {
    AUDIO_MAX_BYTES,
    isSupportedAudioMime,
    audioExtension,
    audioMessagePayload
} = require('../audio-policy');

module.exports = function registerChatMedia(app) {
app.post('/api/chat/image', requireUser, express.raw({ limit: CHAT_IMAGE_MAX_BYTES, type: () => true }), async (req, res) => {
    try {
        const mime = String(req.headers['x-image-mime'] || req.headers['content-type'] || '').split(';')[0].toLowerCase();
        if (!CHAT_IMAGE_TYPES.has(mime)) return res.status(415).json({ success: false, message: '不支持的图片格式' });
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!data.length || data.length > CHAT_IMAGE_MAX_BYTES) return res.status(413).json({ success: false, message: '图片大小必须在 1B 到 10MB 之间' });
        const chatType = req.headers['x-chat-type'] === 'private' ? 'private' : 'group';
        const target = String(req.headers['x-target-user'] || '').trim();
        const gid = parseInt(req.headers['x-group-id'], 10) || 0;
        if (chatType === 'private') {
            if (!target || target === req.user.username) return res.status(400).json({ success: false, message: '私聊目标无效' });
            const isAdminReader = await isAdminUser(req.user.username);
            const [fr] = await pool.query(`SELECT id FROM friend_requests WHERE status='accepted' AND ((from_username=? AND to_username=?) OR (from_username=? AND to_username=?)) LIMIT 1`, [req.user.username, target, target, req.user.username]);
            if (!isAdminReader && fr.length === 0) return res.status(403).json({ success: false, message: '还不是好友' });
        } else {
            if (!gid || (!(await isGroupMember(gid, req.user.username)) && !(await isAdminUser(req.user.username)))) return res.status(403).json({ success: false, message: '不在该群中' });
        }
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg';
        const file = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(CHAT_IMAGE_DIR, file), data, { flag: 'wx' });
        const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        let insertId;
        let payload;
        if (chatType === 'private') {
            const convId = conversationId(req.user.username, target);
            const [r] = await pool.query(`INSERT INTO private_messages (from_username,to_username,conversation_id,content,message_type,image_file,image_expires_at) VALUES (?,?,?,?,?,?,?)`, [req.user.username, target, convId, '', 'image', file, expires]);
            insertId = r.insertId;
            payload = imageMessagePayload({ id: insertId, username: req.user.username, content: '', image_expires_at: expires }, file);
        } else {
            const [r] = await pool.query(`INSERT INTO chat_messages (username,content,is_admin,group_id,message_type,image_file,image_expires_at) VALUES (?,?,?,?,?,?,?)`, [req.user.username, '', await isAdminUser(req.user.username), gid, 'image', file, expires]);
            insertId = r.insertId;
            payload = imageMessagePayload({ id: insertId, username: req.user.username, content: '', image_expires_at: expires }, file);
            payload.groupId = gid;
        }
        payload.imageUrl = `/api/chat/images/${encodeURIComponent(file)}`;
        const wire = JSON.stringify({ type: 'chat_message', chat_type: chatType, group_id: chatType === 'group' ? gid : undefined, target: chatType === 'private' ? target : undefined, message: payload, timestamp: Date.now() });
        for (const [, client] of clients) {
            const allowed = chatType === 'group' ? (client._isAdmin || client.username === req.user.username || await isGroupMember(gid, client.username)) : (client.username === req.user.username || client.username === target);
            if (allowed && client.ws.readyState === 1) client.ws.send(wire);
        }
        for (const aWs of adminClients) if (aWs.readyState === 1) aWs.send(wire);
        res.json({ success: true, data: payload });
    } catch (e) { console.error('chat image upload error:', e); res.status(500).json({ success: false, message: '图片上传失败' }); }
});

app.post('/api/chat/audio', requireUser, express.raw({ limit: AUDIO_MAX_BYTES, type: () => true }), async (req, res) => {
    try {
        const mime = String(req.headers['x-audio-mime'] || req.headers['content-type'] || '').split(';')[0].toLowerCase();
        if (!isSupportedAudioMime(mime)) return res.status(415).json({ success: false, message: '只支持 MP3 音频' });
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!data.length || data.length > AUDIO_MAX_BYTES) return res.status(413).json({ success: false, message: 'MP3 大小必须在 1B 到 20MB 之间' });
        let audioName = 'MP3 音乐';
        try {
            const decoded = decodeURIComponent(String(req.headers['x-audio-name'] || ''));
            const safe = path.basename(decoded).replace(/[\u0000-\u001f\\/:*?"<>|]/g, '').trim();
            if (safe) audioName = safe.slice(0, 255);
        } catch (_) {}
        const chatType = req.headers['x-chat-type'] === 'private' ? 'private' : 'group';
        const target = String(req.headers['x-target-user'] || '').trim();
        const gid = parseInt(req.headers['x-group-id'], 10) || 0;
        if (chatType === 'private') {
            if (!target || target === req.user.username) return res.status(400).json({ success: false, message: '私聊目标无效' });
            const isAdminReader = await isAdminUser(req.user.username);
            const [fr] = await pool.query(`SELECT id FROM friend_requests WHERE status='accepted' AND ((from_username=? AND to_username=?) OR (from_username=? AND to_username=?)) LIMIT 1`, [req.user.username, target, target, req.user.username]);
            if (!isAdminReader && fr.length === 0) return res.status(403).json({ success: false, message: '还不是好友' });
        } else if (!gid || (!(await isGroupMember(gid, req.user.username)) && !(await isAdminUser(req.user.username)))) {
            return res.status(403).json({ success: false, message: '不在该群中' });
        }
        const file = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${audioExtension(mime)}`;
        fs.writeFileSync(path.join(CHAT_AUDIO_DIR, file), data, { flag: 'wx' });
        const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        let payload;
        if (chatType === 'private') {
            const convId = conversationId(req.user.username, target);
            const [r] = await pool.query(`INSERT INTO private_messages (from_username,to_username,conversation_id,content,message_type,audio_file,audio_size,audio_name,audio_expires_at) VALUES (?,?,?,?,?,?,?,?,?)`, [req.user.username, target, convId, '', 'audio', file, data.length, audioName, expires]);
            payload = audioMessagePayload({ id: r.insertId, username: req.user.username, audio_expires_at: expires, audio_size: data.length, audio_name: audioName }, file);
        } else {
            const [r] = await pool.query(`INSERT INTO chat_messages (username,content,is_admin,group_id,message_type,audio_file,audio_size,audio_name,audio_expires_at) VALUES (?,?,?,?,?,?,?,?,?)`, [req.user.username, '', await isAdminUser(req.user.username), gid, 'audio', file, data.length, audioName, expires]);
            payload = audioMessagePayload({ id: r.insertId, username: req.user.username, audio_expires_at: expires, audio_size: data.length, audio_name: audioName }, file);
            payload.groupId = gid;
        }
        const wire = JSON.stringify({ type: 'chat_message', chat_type: chatType, group_id: chatType === 'group' ? gid : undefined, target: chatType === 'private' ? target : undefined, message: payload, timestamp: Date.now() });
        for (const [, client] of clients) {
            const allowed = chatType === 'group' ? (client._isAdmin || client.username === req.user.username || await isGroupMember(gid, client.username)) : (client.username === req.user.username || client.username === target);
            if (allowed && client.ws.readyState === 1) client.ws.send(wire);
        }
        for (const aWs of adminClients) if (aWs.readyState === 1) aWs.send(wire);
        res.json({ success: true, data: payload });
    } catch (e) { console.error('chat audio upload error:', e); res.status(500).json({ success: false, message: '音频上传失败' }); }
});

// 图片文件名为随机不可猜测值；允许管理后台直接预览，移动端仍会携带 Bearer 鉴权。
app.get('/api/chat/images/:file', async (req, res) => {
    const file = path.basename(req.params.file);
    if (!/^[\w-]+\.(jpg|png|webp|gif)$/i.test(file)) return res.status(404).end();
    const full = path.join(CHAT_IMAGE_DIR, file);
    if (!fs.existsSync(full)) return res.status(404).json({ success: false, message: '图片已过期或不存在' });
    res.sendFile(full);
});

app.get('/api/chat/audios/:file', async (req, res) => {
    const file = path.basename(req.params.file);
    if (!/^[\w-]+\.mp3$/i.test(file)) return res.status(404).end();
    const full = path.join(CHAT_AUDIO_DIR, file);
    if (!fs.existsSync(full)) return res.status(404).json({ success: false, message: '音频已过期或不存在' });
    res.type('audio/mpeg').sendFile(full);
});
};
