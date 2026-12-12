/*
 * 聊天媒体：存储目录、图片校验常量、图片消息载荷。
 * 从 server.js 行 85-103 抽取，正文为字节级剪切。
 *
 * ⚠️ 路径修正：这两个常量原先在 server.js 里用 path.join(__dirname, 'data', ...) 解析。
 * 搬到 lib/ 后 __dirname 变成 DRCServer/lib，照搬会指向 DRCServer/lib/data/... ——
 * 目录照常创建、程序不报错，route-profile.test.js 也抓不到（它只比对 HTTP 响应）。
 * 因此显式加一级 '..' 回到 DRCServer 根，使最终目录与抽取前完全一致：
 *   DRCServer/data/chat-images
 *   DRCServer/data/chat-audios
 */
const path = require('path');
const fs = require('fs');

// DRCServer 根目录（本文件在 DRCServer/lib/ 下）
const SERVER_ROOT = path.join(__dirname, '..');

const CHAT_IMAGE_DIR = path.join(SERVER_ROOT, 'data', 'chat-images');
fs.mkdirSync(CHAT_IMAGE_DIR, { recursive: true });
const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const CHAT_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const CHAT_AUDIO_DIR = path.join(SERVER_ROOT, 'data', 'chat-audios');
fs.mkdirSync(CHAT_AUDIO_DIR, { recursive: true });

function imageMessagePayload(row, imageFile) {
    return {
        id: row.id,
        username: row.username || row.from_username,
        content: row.content || '',
        messageType: 'image',
        imageUrl: imageFile ? `/api/chat/images/${encodeURIComponent(imageFile)}` : null,
        imageExpiresAt: row.image_expires_at || null,
        createdAt: row.created_at || new Date().toISOString(),
        isRead: false
    };
}

module.exports = {
    CHAT_AUDIO_DIR,
    CHAT_IMAGE_DIR,
    CHAT_IMAGE_MAX_BYTES,
    CHAT_IMAGE_TYPES,
    imageMessagePayload
};
