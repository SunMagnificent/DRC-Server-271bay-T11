/*
 * 从 server.js 行 1789-1839 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * 本模块是 lib 模块：顶层声明即对外 API（见文件末尾的 module.exports）。
 * ⚠️ 若其中包含基于 __dirname 的路径，__dirname 现在指向 DRCServer/lib，
 *    必须改成 path.join(__dirname, '..', ...) 才是原先的目录。
 */
const path = require('path');
const { extractToken, verifyToken } = require('./auth');

// MDM 在线判断（5分钟内有心跳）
function mdmIsOnline(lastOnline) {
    return (Date.now() - (parseInt(lastOnline) || 0)) < 300000;
}

function mdmFmtTime(ts) {
    if (!ts) return '从未';
    const d = new Date(parseInt(ts));
    return d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' +
        String(d.getMinutes()).padStart(2, '0') + ':' +
        String(d.getSeconds()).padStart(2, '0');
}

function formatFileSize(size) {
    const n = parseInt(size, 10) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function isSafeLocalLogName(name) {
    return /^[\w][\w.-]*\.(log|txt)$/i.test(name) && !name.includes('..') && path.basename(name) === name;
}

// 统一管理台会话鉴权中间件（Web 用 session）
function requireAdminSession(req, res, next) {
    if (!req.session.adminLoggedIn) return res.redirect('/admin/login');
    next();
}
// 保留旧名（内部 API 使用）
function requireMdmLogin(req, res, next) {
    if (!req.session.adminLoggedIn) return res.status(401).json({ success: false, message: '未登录' });
    next();
}
// MDM 指令接口：支持 Web 会话 或 App 管理端 Bearer token
function requireAdminOrMdmLogin(req, res, next) {
    const token = extractToken(req);
    if (token) {
        const payload = verifyToken(token);
        if (payload && payload.type === 'admin') {
            req.admin = payload;
            return next();
        }
    }
    if (req.session.adminLoggedIn) return next();
    return res.status(401).json({ success: false, message: '未登录' });
}

module.exports = {
    formatFileSize,
    isSafeLocalLogName,
    mdmFmtTime,
    mdmIsOnline,
    requireAdminOrMdmLogin,
    requireAdminSession,
    requireMdmLogin
};
