/*
 * 从 server.js 行 121-387 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerAdminApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, hashPassword, verifyPassword } = require('../db');
const {
    checkLoginLimit,
    recordLoginFailure,
    recordLoginSuccess,
    requireAdmin,
    signToken
} = require('../lib/auth');
const { disconnectUser } = require('../lib/ws-registry');
const { normalizeKeyType, normalizeKeyPrefix, buildKeyCode } = require('../key-utils');
const { changeAdminUsername } = require('../lib/admin-accounts');

module.exports = function registerAdminApi(app) {
app.post('/api/admin/login', async (req, res) => {
    try {
        const { username, password } = req.body;

        if (!username || !password) {
            return res.json({ success: false, message: '请输入账号和密码' });
        }

        const limitKey = `admin:${req.ip}:${username}`;
        const limit = checkLoginLimit(limitKey);
        if (!limit.ok) {
            return res.json({ success: false, message: `尝试次数过多，请 ${limit.retryAfter} 秒后再试` });
        }

        const [admins] = await pool.query(
            'SELECT * FROM admins WHERE username = ?',
            [username]
        );

        if (admins.length === 0) {
            recordLoginFailure(limitKey);
            return res.json({ success: false, message: '管理员账号不存在' });
        }

        const admin = admins[0];

        if (!verifyPassword(password, admin.password_hash)) {
            recordLoginFailure(limitKey);
            return res.json({ success: false, message: '密码错误' });
        }

        await pool.query('UPDATE admins SET last_login = NOW() WHERE id = ?', [admin.id]);

        const token = signToken({ type: 'admin', aid: admin.id, username: admin.username });
        recordLoginSuccess(limitKey);
        res.json({
            success: true,
            message: '登录成功',
            data: { adminId: admin.id, username: admin.username, token }
        });

    } catch (error) {
        console.error('管理员登录错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 生成激活密钥
app.post('/api/admin/generate-keys', requireAdmin, async (req, res) => {
    try {
        const count = Math.min(Math.max(parseInt(req.body.count) || 1, 1), 100);
        const daysValid = Math.min(Math.max(parseInt(req.body.daysValid) || 30, 1), 3650);
        let keyType;
        let prefix;
        try {
            keyType = normalizeKeyType(req.body.keyType);
            prefix = normalizeKeyPrefix(req.body.prefix);
        } catch (_) {
            return res.json({ success: false, message: '卡密类型或前缀格式无效' });
        }

        const keys = [];
        const expireDate = new Date();
        expireDate.setDate(expireDate.getDate() + daysValid);

        for (let i = 0; i < count; i++) {
            const keyCode = buildKeyCode(prefix);
            await pool.query(
                'INSERT INTO activation_keys (key_code, key_type, valid_days, expire_date) VALUES (?, ?, ?, ?)',
                [keyCode, keyType, daysValid, new Date()]
            );
            keys.push({ key: keyCode, keyType, validDays: daysValid, expireDate });
        }

        res.json({
            success: true,
            message: `成功生成 ${count} 个${keyType === 'renewal' ? '续费' : '账号激活'}卡密`,
            data: keys
        });

    } catch (error) {
        console.error('生成密钥错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 获取所有用户
app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const [users] = await pool.query(`
            SELECT u.id, u.username, u.created_at, u.last_login, u.is_active,
                   (SELECT ak.expire_date FROM activation_keys ak
                    WHERE ak.user_id = u.id AND ak.is_used = TRUE
                    ORDER BY ak.used_at DESC LIMIT 1) AS expire_date
            FROM users u
            ORDER BY u.created_at DESC
        `);

        res.json({ success: true, data: users });
    } catch (error) {
        console.error('获取用户列表错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 授予权限
app.post('/api/admin/grant-permission', requireAdmin, async (req, res) => {
    try {
        const { userId, permission } = req.body;

        await pool.query(
            'INSERT INTO permissions (user_id, permission_name) VALUES (?, ?) ON DUPLICATE KEY UPDATE granted_at = NOW()',
            [userId, permission]
        );

        res.json({ success: true, message: '权限已授予' });
    } catch (error) {
        console.error('授予权限错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 撤销权限
app.post('/api/admin/revoke-permission', requireAdmin, async (req, res) => {
    try {
        const { userId, permission } = req.body;

        await pool.query(
            'DELETE FROM permissions WHERE user_id = ? AND permission_name = ?',
            [userId, permission]
        );

        res.json({ success: true, message: '权限已撤销' });
    } catch (error) {
        console.error('撤销权限错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 发布公告
app.post('/api/admin/announce', requireAdmin, async (req, res) => {
    try {
        const { title, content, showAlways, updateType, updateVersionCode, updateUrl, updateTitle } = req.body;
        const priority = Math.max(-1000, Math.min(1000, Number.parseInt(req.body.priority, 10) || 0));
        const color = req.body.color === 'orange' ? 'orange' : 'green';

        // 获取当前最大版本号
        const [result] = await pool.query('SELECT MAX(version) as maxVersion FROM announcements');
        const nextVersion = (Number(result?.[0]?.maxVersion) || 0) + 1;

        await pool.query(
            'INSERT INTO announcements (title, content, version, show_always, priority, color, update_type, update_version_code, update_url, update_title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [title, content, nextVersion, showAlways ? 1 : 0, priority, color, updateType || null, updateVersionCode || null, updateUrl || null, updateTitle || null]
        );

        res.json({ success: true, message: '公告已发布' });
    } catch (error) {
        console.error('发布公告错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// ============ 新增：管理员接口 ============

// 查询操作日志（分页 + 可按 action 过滤）
app.get('/api/admin/logs', requireAdmin, async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 100, 500);
        const offset = parseInt(req.query.offset) || 0;
        const action = req.query.action || null;

        const params = [];
        let where = '';
        if (action) { where = 'WHERE action = ?'; params.push(action); }
        params.push(limit, offset);

        const [logs] = await pool.query(
            `SELECT id, user_id, username, action, details, ip_address, created_at
             FROM operation_logs ${where}
             ORDER BY created_at DESC LIMIT ? OFFSET ?`,
            params
        );
        const [count] = await pool.query(
            `SELECT COUNT(*) AS total FROM operation_logs ${where}`,
            action ? [action] : []
        );
        res.json({ success: true, data: { logs, total: count[0].total } });
    } catch (e) {
        console.error('查询日志错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 查询密钥列表（可筛选 used/unused/expired）
app.get('/api/admin/keys', requireAdmin, async (req, res) => {
    try {
        const filter = req.query.filter; // used | unused | expired | all
        let where = '';
        if (filter === 'used') where = 'WHERE is_used = TRUE';
        else if (filter === 'unused') where = 'WHERE is_used = FALSE';
        else if (filter === 'expired') where = 'WHERE is_used = TRUE AND expire_date < NOW()';

        const [keys] = await pool.query(
            `SELECT ak.id, ak.key_code, ak.key_type, ak.valid_days, ak.user_id, u.username,
                    CASE WHEN ak.is_used = TRUE THEN ak.expire_date ELSE DATE_ADD(NOW(), INTERVAL COALESCE(ak.valid_days, 30) DAY) END AS expire_date,
                    ak.created_at, ak.is_used, ak.used_at
             FROM activation_keys ak
             LEFT JOIN users u ON ak.user_id = u.id
             ${where}
             ORDER BY ak.created_at DESC LIMIT 500`
        );
        res.json({ success: true, data: keys });
    } catch (e) {
        console.error('查询密钥错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 修改管理员自己的密码
app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
    try {
        const { oldPassword, newPassword } = req.body;
        if (!oldPassword || !newPassword) return res.json({ success: false, message: '请填写完整' });
        if (newPassword.length < 6) return res.json({ success: false, message: '新密码至少6位' });

        const [rows] = await pool.query('SELECT password_hash FROM admins WHERE id = ?', [req.admin.aid]);
        if (rows.length === 0) return res.json({ success: false, message: '管理员不存在' });
        if (!verifyPassword(oldPassword, rows[0].password_hash)) {
            return res.json({ success: false, message: '原密码错误' });
        }
        await pool.query('UPDATE admins SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.admin.aid]);
        res.json({ success: true, message: '密码修改成功' });
    } catch (e) {
        console.error('管理员改密错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 管理员修改自己的用户名（API 与 Web 共用逻辑）
// 实现见 lib/admin-accounts.js（字节级剪切）

app.post('/api/admin/change-username', requireAdmin, async (req, res) => {
    try {
        const { oldPassword, newUsername } = req.body;
        const r = await changeAdminUsername(req.admin.aid, oldPassword, newUsername);
        res.json({ success: r.ok, message: r.message });
    } catch (e) {
        console.error('管理员改用户名错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 启用/停用用户账号
app.post('/api/admin/toggle-user-active', requireAdmin, async (req, res) => {
    try {
        const { userId, active } = req.body;
        if (!userId) return res.json({ success: false, message: '缺少 userId' });
        await pool.query('UPDATE users SET is_active = ? WHERE id = ?', [active ? 1 : 0, userId]);

        if (!active) {
            const [rows] = await pool.query('SELECT username FROM users WHERE id = ?', [userId]);
            if (rows.length > 0) disconnectUser(rows[0].username);
        }
        res.json({ success: true, message: active ? '账号已启用' : '账号已停用' });
    } catch (e) {
        console.error('切换账号状态错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});
};
