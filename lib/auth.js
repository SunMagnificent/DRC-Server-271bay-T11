/*
 * 从 server.js 的「Token 鉴权（简易 HMAC-SHA256 签名）」分区抽取而来。
 * 正文为字节级剪切，未做任何改写。
 *
 * 自包含性：本模块只依赖下面 require 的项，不引用 server.js 的任何隐式作用域。
 */
const crypto = require('crypto');
const { pool } = require('../db');
const { requireEnv } = require('./config');

const TOKEN_SECRET = requireEnv('DRC_TOKEN_SECRET');
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

function b64url(buf) {
    return Buffer.from(buf).toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function b64urlDecode(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Buffer.from(s, 'base64').toString('utf8');
}
function signToken(payload, ttlMs = TOKEN_TTL_MS) {
    const body = b64url(JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + ttlMs }));
    const sig = b64url(crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest());
    return `${body}.${sig}`;
}
function safeEqual(a, b) {
    try {
        const ba = Buffer.from(String(a));
        const bb = Buffer.from(String(b));
        if (ba.length !== bb.length) return false;
        return crypto.timingSafeEqual(ba, bb);
    } catch (_) { return false; }
}
function verifyToken(token) {
    if (!token || !token.includes('.')) return null;
    const [body, sig] = token.split('.');
    const expected = b64url(crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest());
    if (!safeEqual(sig, expected)) return null;
    try {
        const payload = JSON.parse(b64urlDecode(body));
        if (payload.exp && payload.exp < Date.now()) return null;
        return payload;
    } catch (e) { return null; }
}

function requirePlayground(req, res, next) {
    const payload = verifyToken(extractToken(req));
    if (!payload || payload.type !== 'playground') {
        return res.status(401).json({ success: false, message: '游乐场登录已过期，请重新进入' });
    }
    req.user = payload;
    next();
}

// 登录限速：同一 IP + 用户名 15 分钟内最多失败 8 次
const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 8;
const LOCKOUT_MS = 15 * 60 * 1000;
function checkLoginLimit(key) {
    const now = Date.now();
    const rec = loginAttempts.get(key);
    if (!rec) return { ok: true };
    if (now - rec.firstAt > LOCKOUT_MS) {
        loginAttempts.delete(key);
        return { ok: true };
    }
    if (rec.count >= MAX_LOGIN_ATTEMPTS) {
        return { ok: false, retryAfter: Math.ceil((rec.firstAt + LOCKOUT_MS - now) / 1000) };
    }
    return { ok: true };
}
function recordLoginFailure(key) {
    const now = Date.now();
    const rec = loginAttempts.get(key);
    if (!rec || now - rec.firstAt > LOCKOUT_MS) {
        loginAttempts.set(key, { firstAt: now, count: 1 });
    } else {
        rec.count++;
    }
}
function recordLoginSuccess(key) {
    loginAttempts.delete(key);
}
// 定期清理过期的限速记录
setInterval(() => {
    const now = Date.now();
    for (const [k, rec] of loginAttempts) {
        if (now - rec.firstAt > LOCKOUT_MS) loginAttempts.delete(k);
    }
}, 10 * 60 * 1000).unref();

// 提取请求中的 token
function extractToken(req) {
    const h = req.headers['authorization'] || '';
    if (h.startsWith('Bearer ')) return h.slice(7);
    return req.headers['x-drc-token'] || null;
}

// 中间件：需要用户 token（含账户状态和密钥到期校验）;管理员 token 也可通过
async function requireUser(req, res, next) {
    const payload = verifyToken(extractToken(req));
    if (!payload || (payload.type !== 'user' && payload.type !== 'admin')) {
        return res.status(401).json({ success: false, message: '未登录或登录已过期' });
    }
    if (payload.type === 'admin') {
        // 管理员 token：从数据库读取当前用户名，保证 Web 端改名后 App 旧会话也能同步
        try {
            let admin = null;
            if (payload.aid) {
                const [rows] = await pool.query('SELECT id, username FROM admins WHERE id = ?', [payload.aid]);
                admin = rows[0] || null;
            }
            if (!admin) {
                // 兼容旧 token（如 Web 管理台 ws-token 未带 aid）：按用户名回退
                const [rows] = await pool.query('SELECT id, username FROM admins WHERE username = ?', [payload.username]);
                admin = rows[0] || null;
            }
            if (admin) {
                req.user = { ...payload, aid: admin.id, username: admin.username };
                return next();
            }
            // 管理员已被删除
            return res.status(401).json({ success: false, message: '未登录或登录已过期' });
        } catch (e) {
            console.error('requireUser admin check error:', e);
            return res.status(500).json({ success: false, message: '服务器错误' });
        }
    }
    try {
        const [users] = await pool.query('SELECT is_active FROM users WHERE username = ?', [payload.username]);
        if (users.length === 0 || !users[0].is_active) {
            return res.status(403).json({ success: false, message: '账号已被停用' });
        }
        const [keys] = await pool.query(
            'SELECT expire_date, disabled FROM activation_keys WHERE user_id = ? AND is_used = TRUE ORDER BY used_at DESC LIMIT 1',
            [payload.uid]
        );
        if (keys.length > 0) {
            if (keys[0].disabled) {
                return res.status(403).json({ success: false, message: '密钥已被管理员禁用' });
            }
            if (new Date(keys[0].expire_date) < new Date()) {
                return res.status(403).json({ success: false, message: '激活密钥已过期，请续期' });
            }
        }
    } catch (e) {
        console.error('requireUser check error:', e);
        return res.status(500).json({ success: false, message: '服务器错误' });
    }
    req.user = payload;
    next();
}

// 中间件：需要管理员 token
function requireAdmin(req, res, next) {
    const payload = verifyToken(extractToken(req));
    if (!payload || payload.type !== 'admin') {
        return res.status(401).json({ success: false, message: '未登录或权限不足' });
    }
    req.admin = payload;
    next();
}


module.exports = {
    LOCKOUT_MS,
    MAX_LOGIN_ATTEMPTS,
    TOKEN_SECRET,
    TOKEN_TTL_MS,
    b64url,
    b64urlDecode,
    checkLoginLimit,
    extractToken,
    loginAttempts,
    recordLoginFailure,
    recordLoginSuccess,
    requireAdmin,
    requireUser,
    requirePlayground,
    safeEqual,
    signToken,
    verifyToken
};
