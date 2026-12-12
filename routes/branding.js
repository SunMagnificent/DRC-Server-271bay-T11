/*
 * 应用内品牌资源（登录页 Logo / 应用显示名）
 *
 * 分两段注册：
 *   registerBrandingApi(app)   —— 公开接口，注册在 app.use(session(...)) **之前**
 *                                 （登录页要用，不能依赖后台会话）
 *   registerBrandingAdmin(app) —— 后台上传页，必须注册在 session 之后
 *
 * 客户端缓存协议（服务端带宽很小，必须避免重复下载）：
 *   1) GET /api/branding  → 只有 version（内容 sha256 前缀）等元数据，Payload 极小
 *   2) 客户端本地比对 version，**变了才** GET /api/branding/logo（URL 自带 ?v=版本号）
 *   3) /api/branding/logo 每次都返回图片字节，不做 304
 *
 * ⚠️ 第 3 条是踩坑后的结论：接口曾经用 "If-None-Match 命中就回 304" 来省流量，
 *    但客户端请求图片时送的 If-None-Match 正是它刚拿到的**服务端当前版本**，
 *    于是服务端每次都判命中、回 304；客户端把 304 理解为"没有新图片"，
 *    继续显示旧图标 —— 表现就是「后台上传了新图标，客户端永远是原始图标」。
 *    URL 里的 v 已经是内容指纹，同一版本号的内容不可能变，所以直接发字节
 *    既不会取到过期内容，也不会多花流量（客户端只在 version 变化时才请求这一跳）。
 */
const express = require('express');
const { pool } = require('../db');
const { requireAdminSession } = require('../lib/mdm-helpers');
const {
    BRANDING_MAX_BYTES,
    clearBranding,
    currentBranding,
    saveBranding
} = require('../lib/branding');

function brandingMetaPayload() {
    const branding = currentBranding();
    return {
        version: branding.version,
        name: branding.name,
        updatedAt: branding.updatedAt,
        url: branding.version ? `/api/branding/logo?v=${encodeURIComponent(branding.version)}` : ''
    };
}

function registerBrandingApi(app) {
    app.get('/api/branding', (req, res) => {
        try {
            res.json({ success: true, data: brandingMetaPayload() });
        } catch (e) {
            res.json({ success: false, message: '服务器错误' });
        }
    });

    // 图片本体：始终返回字节。
    // 刻意不发 ETag / Last-Modified（sendFile 同样关掉），避免 Express 自动回 304 ——
    // 旧版客户端会把 304 当成"没有更新"，从而永远显示旧图标（详见文件头注释）。
    app.get('/api/branding/logo', (req, res) => {
        const branding = currentBranding();
        if (!branding.file) return res.status(404).json({ success: false, message: '未配置自定义图标' });
        res.set('Cache-Control', 'public, max-age=86400');
        res.type(branding.mime || 'image/png');
        res.sendFile(branding.file, { etag: false, lastModified: false });
    });
}

function registerBrandingAdmin(app) {
    app.get('/admin/branding', requireAdminSession, (req, res) => {
        const branding = currentBranding();
        res.render('admin/branding', {
            username: req.session.adminUsername,
            branding: brandingMetaPayload(),
            has_logo: !!branding.file,
            max_mb: Math.round(BRANDING_MAX_BYTES / 1024 / 1024)
        });
    });

    // 二进制直传（不用 multipart，避免引入 multer）：
    //   body = 图片原始字节，Content-Type = image/png|jpeg|webp，X-Logo-Name = 应用显示名
    app.post('/admin/branding', requireAdminSession, express.raw({ limit: BRANDING_MAX_BYTES, type: () => true }), async (req, res) => {
        try {
            const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
            const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
            let name = '';
            try {
                name = decodeURIComponent(String(req.headers['x-logo-name'] || ''));
            } catch (_) {
                name = '';
            }
            const saved = saveBranding(data, mime, name);
            await logAction(req, 'branding_update', `logo ${saved.version} ${saved.mime}`);
            res.json({ success: true, message: '图标已更新', data: brandingMetaPayload() });
        } catch (e) {
            res.json({ success: false, message: e.message || '上传失败' });
        }
    });

    app.post('/admin/branding/reset', requireAdminSession, async (req, res) => {
        try {
            clearBranding();
            await logAction(req, 'branding_reset', 'restore built-in logo');
            res.json({ success: true, message: '已恢复内置图标' });
        } catch (e) {
            res.json({ success: false, message: '服务器错误' });
        }
    });
}

async function logAction(req, action, details) {
    try {
        await pool.query(
            'INSERT INTO operation_logs (username, action, details, ip_address) VALUES (?, ?, ?, ?)',
            [req.session.adminUsername || 'admin', action, details, req.ip]
        );
    } catch (_) {
    }
}

module.exports = { registerBrandingApi, registerBrandingAdmin };
