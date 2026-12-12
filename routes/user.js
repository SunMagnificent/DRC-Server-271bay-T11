/*
 * 从 server.js 行 127-207 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerUserApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, hashPassword, verifyPassword, isAdminUser } = require('../db');
const { requireUser } = require('../lib/auth');

module.exports = function registerUserApi(app) {
app.post('/api/user/change-password', requireUser, async (req, res) => {
    try {
        const { oldPassword, newPassword } = req.body;
        if (!oldPassword || !newPassword) return res.json({ success: false, message: '请填写完整' });
        if (newPassword.length < 6) return res.json({ success: false, message: '新密码至少6位' });

        const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [req.user.uid]);
        if (rows.length === 0) return res.json({ success: false, message: '用户不存在' });
        if (!verifyPassword(oldPassword, rows[0].password_hash)) {
            return res.json({ success: false, message: '原密码错误' });
        }
        await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.user.uid]);
        await pool.query(
            'INSERT INTO operation_logs (user_id, username, action, ip_address) VALUES (?, ?, ?, ?)',
            [req.user.uid, req.user.username, 'change_password', req.ip]
        );
        res.json({ success: true, message: '密码修改成功' });
    } catch (e) {
        console.error('用户改密错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 用户查询自己密钥状态（到期时间、剩余天数）
app.get('/api/user/key-status', requireUser, async (req, res) => {
    try {
        const [keys] = await pool.query(
            `SELECT expire_date, used_at, disabled FROM activation_keys
             WHERE user_id = ? AND is_used = TRUE
             ORDER BY used_at DESC LIMIT 1`,
            [req.user.uid]
        );
        if (keys.length === 0) {
            return res.json({ success: true, data: { hasKey: false } });
        }
        const expire = new Date(keys[0].expire_date);
        const remainMs = expire.getTime() - Date.now();
        const remainDays = Math.max(0, Math.ceil(remainMs / (24 * 3600 * 1000)));
        const disabled = keys[0].disabled == 1;
        res.json({
            success: true,
            data: {
                hasKey: true,
                expireDate: keys[0].expire_date,
                usedAt: keys[0].used_at,
                remainDays,
                disabled,
                expired: remainMs <= 0 || disabled
            }
        });
    } catch (e) {
        console.error('查询密钥状态错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 当前登录用户/管理员信息（App 启动时刷新会话，保证 Web 端改名后同步）
app.get('/api/me', requireUser, async (req, res) => {
    try {
        if (req.user.type === 'admin') {
            const [admins] = await pool.query('SELECT id, username FROM admins WHERE id = ?', [req.user.aid]);
            if (admins.length === 0) return res.status(401).json({ success: false, message: '未登录或登录已过期' });
            return res.json({ success: true, data: { userId: admins[0].id, username: admins[0].username, isAdmin: true } });
        }
        const [users] = await pool.query('SELECT id, username, is_active FROM users WHERE id = ?', [req.user.uid]);
        if (users.length === 0) return res.status(401).json({ success: false, message: '未登录或登录已过期' });
        const u = users[0];
        if (!u.is_active) return res.status(403).json({ success: false, message: '账号已被停用' });
        res.json({
            success: true,
            data: {
                userId: u.id,
                username: u.username,
                isAdmin: await isAdminUser(u.username)
            }
        });
    } catch (e) {
        console.error('/api/me error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});
};
