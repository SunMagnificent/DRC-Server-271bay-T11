/*
 * 从 server.js 行 1757-2137 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 register(app) 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系），
 * 因此不要随意调整调用位置。
 */
const crypto = require('crypto');
const { pool, hashPassword, verifyPassword, ensureUserInDefaultGroup } = require('../db');
const { checkLoginLimit, recordLoginFailure, recordLoginSuccess } = require('../lib/auth');
const { requireAdminSession, mdmIsOnline } = require('../lib/mdm-helpers');
const { disconnectUser } = require('../lib/ws-registry');
const { normalizeKeyType, normalizeKeyPrefix, buildKeyCode } = require('../key-utils');
const { changeAdminUsername } = require('../lib/admin-accounts');

module.exports = function registerAdminPages(app) {
app.get('/', (req, res) => res.render('portal'));
app.get('/register', (req, res) => res.render('register'));

// ─── 管理台 会话 ────────────────────────────────────────────────────────

app.get('/admin/login', (req, res) => {
    if (req.session.adminLoggedIn) return res.redirect('/admin/');
    res.render('admin/login', { error: null });
});

app.post('/admin/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const limitKey = `web-admin:${req.ip}:${username}`;
        const limit = checkLoginLimit(limitKey);
        if (!limit.ok) {
            return res.render('admin/login', { error: `尝试次数过多，请 ${limit.retryAfter} 秒后再试` });
        }
        const [admins] = await pool.query('SELECT * FROM admins WHERE username = ?', [username]);
        if (!admins.length || !verifyPassword(password, admins[0].password_hash)) {
            recordLoginFailure(limitKey);
            return res.render('admin/login', { error: '账号或密码错误' });
        }
        recordLoginSuccess(limitKey);
        await pool.query('UPDATE admins SET last_login = NOW() WHERE id = ?', [admins[0].id]);
        req.session.adminLoggedIn = true;
        req.session.adminId = admins[0].id;
        req.session.adminUsername = admins[0].username;
        // 显式等 session 写盘再跳转，避免 FileStore 异步落后
        req.session.save((err) => {
            if (err) {
                console.error('session save error:', err);
                return res.render('admin/login', { error: '会话保存失败: ' + err.message });
            }
            res.redirect('/admin/');
        });
    } catch (e) {
        console.error('admin login error:', e);
        res.render('admin/login', { error: '服务器错误' });
    }
});

app.get('/admin/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/admin/login');
});

// ─── 管理台 Dashboard ───────────────────────────────────────────────────

app.get('/admin/', requireAdminSession, async (req, res) => {
    try {
        const [[userCnt]] = await pool.query('SELECT COUNT(*) AS c FROM users');
        const [[keyTotal]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys');
        const [[keyUsed]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys WHERE is_used = TRUE');
        const [[mdmTotal]] = await pool.query('SELECT COUNT(*) AS c FROM mdm_devices');
        const [mdmDevices] = await pool.query('SELECT last_online FROM mdm_devices');
        const mdmOnline = mdmDevices.filter(d => mdmIsOnline(d.last_online)).length;
        const [[logCnt]] = await pool.query('SELECT COUNT(*) AS c FROM operation_logs');
        const [recentLogs] = await pool.query('SELECT username, action, details, created_at FROM operation_logs ORDER BY created_at DESC LIMIT 8');

        res.render('admin/dashboard', {
            username: req.session.adminUsername,
            stats: { userCount: userCnt.c, keyTotal: keyTotal.c, keyUsed: keyUsed.c, mdmTotal: mdmTotal.c, mdmOnline, logCount: logCnt.c },
            recentLogs
        });
    } catch (e) {
        console.error('dashboard error:', e);
        res.status(500).send('服务器错误');
    }
});

// ─── 用户管理 ──────────────────────────────────────────────────────────

app.get('/admin/users', requireAdminSession, async (req, res) => {
    try {
        const [users] = await pool.query(`
            SELECT u.id, u.username, u.created_at, u.last_login, u.is_active,
                   (SELECT ak.expire_date FROM activation_keys ak
                    WHERE ak.user_id = u.id AND ak.is_used = TRUE
                    ORDER BY ak.used_at DESC LIMIT 1) AS expire_date,
                   (SELECT COUNT(*) FROM permissions p WHERE p.user_id = u.id AND p.permission_name = 'fuck_wangbaosen') AS max_cnt
            FROM users u
            ORDER BY u.created_at DESC
        `);
        const list = users.map(u => ({ ...u, hasDrcMax: u.max_cnt > 0 }));
        res.render('admin/users', { username: req.session.adminUsername, users: list });
    } catch (e) {
        console.error('users list error:', e);
        res.status(500).send('服务器错误');
    }
});

app.post('/admin/users/create', requireAdminSession, async (req, res) => {
    try {
        const { username, password, daysValid = 30 } = req.body;
        if (!username || !password) return res.json({ success: false, message: '请填写完整' });
        if (username.length < 3 || username.length > 20) return res.json({ success: false, message: '用户名长度 3-20' });
        if (password.length < 6) return res.json({ success: false, message: '密码至少 6 位' });

        const [exist] = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
        if (exist.length) return res.json({ success: false, message: '用户名已存在' });

        const hashed = hashPassword(password);
        const [ur] = await pool.query('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username, hashed]);
        const userId = ur.insertId;

        // 附送一个已激活的密钥
        const keyCode = buildKeyCode('');
        const expire = new Date();
        expire.setDate(expire.getDate() + parseInt(daysValid));
        await pool.query(
            'INSERT INTO activation_keys (key_code, key_type, valid_days, user_id, expire_date, is_used, used_at) VALUES (?, ?, ?, ?, ?, TRUE, NOW())',
            [keyCode, 'activation', Math.max(1, parseInt(daysValid, 10) || 30), userId, expire]
        );
        await pool.query('INSERT INTO operation_logs (user_id, username, action, details) VALUES (?, ?, ?, ?)',
            [userId, username, 'admin_create_user', `by ${req.session.adminUsername}, key=${keyCode}, days=${daysValid}`]);
        await ensureUserInDefaultGroup(username);

        res.json({ success: true, message: `用户已创建，绑定密钥 ${keyCode}（有效 ${daysValid} 天）` });
    } catch (e) {
        console.error('user create error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/users/toggle-active', requireAdminSession, async (req, res) => {
    try {
        const { userId, active } = req.body;
        await pool.query('UPDATE users SET is_active = ? WHERE id = ?', [active ? 1 : 0, userId]);
        if (!active) {
            const [rows] = await pool.query('SELECT username FROM users WHERE id = ?', [userId]);
            if (rows.length > 0) disconnectUser(rows[0].username);
        }
        res.json({ success: true, message: active ? '账号已启用' : '账号已停用' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/users/grant-max', requireAdminSession, async (req, res) => {
    try {
        const { userId } = req.body;
        await pool.query(
            'INSERT INTO permissions (user_id, permission_name, granted_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE granted_at = NOW()',
            [userId, 'fuck_wangbaosen', req.session.adminUsername]
        );
        res.json({ success: true, message: '已授予 DRC Max 权限' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/users/revoke-max', requireAdminSession, async (req, res) => {
    try {
        const { userId } = req.body;
        await pool.query('DELETE FROM permissions WHERE user_id = ? AND permission_name = ?', [userId, 'fuck_wangbaosen']);
        res.json({ success: true, message: '已撤销 DRC Max 权限' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

// ─── 密钥管理 ──────────────────────────────────────────────────────────

app.get('/admin/keys', requireAdminSession, async (req, res) => {
    try {
        const filter = req.query.filter || 'all';
        let where = '';
        if (filter === 'used') where = 'WHERE ak.is_used = TRUE AND (ak.disabled = FALSE OR ak.disabled IS NULL)';
        else if (filter === 'unused') where = 'WHERE ak.is_used = FALSE AND (ak.disabled = FALSE OR ak.disabled IS NULL)';
        else if (filter === 'expired') where = 'WHERE ak.is_used = TRUE AND ak.expire_date < NOW() AND (ak.disabled = FALSE OR ak.disabled IS NULL)';
        else if (filter === 'disabled') where = 'WHERE ak.disabled = TRUE';

        const [keys] = await pool.query(`
            SELECT ak.id, ak.key_code, ak.key_type, ak.valid_days, ak.user_id, u.username,
                   CASE WHEN ak.is_used = TRUE THEN ak.expire_date ELSE DATE_ADD(NOW(), INTERVAL COALESCE(ak.valid_days, 30) DAY) END AS expire_date,
                   ak.created_at, ak.is_used, ak.used_at, ak.disabled
            FROM activation_keys ak
            LEFT JOIN users u ON ak.user_id = u.id
            ${where}
            ORDER BY ak.created_at DESC LIMIT 500
        `);
        const [[total]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys');
        const [[used]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys WHERE is_used = TRUE AND (disabled = FALSE OR disabled IS NULL)');
        const [[unused]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys WHERE is_used = FALSE AND (disabled = FALSE OR disabled IS NULL)');
        const [[expired]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys WHERE is_used = TRUE AND expire_date < NOW() AND (disabled = FALSE OR disabled IS NULL)');
        const [[disabledStats]] = await pool.query('SELECT COUNT(*) AS c FROM activation_keys WHERE disabled = TRUE');

        res.render('admin/keys', {
            username: req.session.adminUsername,
            keys, filter,
            stats: { total: total.c, used: used.c, unused: unused.c, expired: expired.c, disabled: disabledStats.c }
        });
    } catch (e) {
        console.error('keys list error:', e);
        res.status(500).send('服务器错误');
    }
});

app.post('/admin/keys/generate', requireAdminSession, async (req, res) => {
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
        const expire = new Date();
        expire.setDate(expire.getDate() + daysValid);

        const keys = [];
        for (let i = 0; i < count; i++) {
            const kc = buildKeyCode(prefix);
            await pool.query('INSERT INTO activation_keys (key_code, key_type, valid_days, expire_date) VALUES (?, ?, ?, ?)', [kc, keyType, daysValid, new Date()]);
            keys.push({ key: kc, keyType, validDays: daysValid, expireDate: expire });
        }
        res.json({ success: true, message: `成功生成 ${count} 个${keyType === 'renewal' ? '续费' : '账号激活'}卡密（有效 ${daysValid} 天）`, data: keys });
    } catch (e) {
        console.error('gen keys error:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/keys/disable', requireAdminSession, async (req, res) => {
    try {
        const { keyId } = req.body;
        await pool.query('UPDATE activation_keys SET disabled = TRUE WHERE id = ?', [keyId]);
        const [rows] = await pool.query(
            'SELECT u.username FROM activation_keys ak JOIN users u ON u.id = ak.user_id WHERE ak.id = ? AND ak.is_used = TRUE',
            [keyId]
        );
        if (rows.length > 0) disconnectUser(rows[0].username);
        res.json({ success: true, message: '密钥已禁用' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/keys/enable', requireAdminSession, async (req, res) => {
    try {
        const { keyId } = req.body;
        await pool.query('UPDATE activation_keys SET disabled = FALSE WHERE id = ?', [keyId]);
        res.json({ success: true, message: '密钥已启用' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/keys/modify-expiry', requireAdminSession, async (req, res) => {
    try {
        const { keyId, newExpireDate } = req.body;
        if (!keyId || !newExpireDate) return res.json({ success: false, message: '参数不完整' });
        const requestedExpiry = new Date(newExpireDate);
        if (Number.isNaN(requestedExpiry.getTime())) return res.json({ success: false, message: '到期日期无效' });
        const [keys] = await pool.query('SELECT is_used FROM activation_keys WHERE id = ?', [keyId]);
        if (keys.length === 0) return res.json({ success: false, message: '卡密不存在' });
        if (keys[0].is_used) {
            await pool.query('UPDATE activation_keys SET expire_date = ? WHERE id = ?', [requestedExpiry, keyId]);
        } else {
            await pool.query(
                'UPDATE activation_keys SET valid_days = GREATEST(1, CEIL(TIMESTAMPDIFF(SECOND, NOW(), ?) / 86400)), expire_date = ? WHERE id = ?',
                [requestedExpiry, requestedExpiry, keyId]
            );
        }
        res.json({ success: true, message: '密钥时限已更新' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

// ─── 公告管理 ──────────────────────────────────────────────────────────

app.get('/admin/announcements', requireAdminSession, async (req, res) => {
    try {
        const [announcements] = await pool.query('SELECT * FROM announcements ORDER BY priority DESC, version DESC LIMIT 50');
        res.render('admin/announcements', { username: req.session.adminUsername, announcements });
    } catch (e) {
        res.status(500).send('服务器错误');
    }
});

app.post('/admin/announcements/publish', requireAdminSession, async (req, res) => {
    try {
        const { title, content, showAlways, updateType, updateVersionCode, updateUrl, updateTitle } = req.body;
        const priority = Math.max(-1000, Math.min(1000, Number.parseInt(req.body.priority, 10) || 0));
        const color = req.body.color === 'orange' ? 'orange' : 'green';
        if (!title || !content) return res.json({ success: false, message: '请填写完整' });
        const [[r]] = await pool.query('SELECT MAX(version) AS mv FROM announcements');
        const next = (r.mv || 0) + 1;
        await pool.query(
            'INSERT INTO announcements (title, content, version, show_always, priority, color, update_type, update_version_code, update_url, update_title) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [title, content, next, showAlways ? 1 : 0, priority, color, updateType || null, updateVersionCode || null, updateUrl || null, updateTitle || null]
        );
        res.json({ success: true, message: `公告已发布 (v${next})` });
    } catch (e) {
        console.error(e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// ─── 删除公告 ───
app.post('/admin/announcements/delete', requireAdminSession, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.json({ success: false, message: '缺少公告ID' });
        await pool.query('DELETE FROM announcements WHERE id = ?', [id]);
        res.json({ success: true, message: '已删除' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

// ─── 操作日志 ──────────────────────────────────────────────────────────

app.get('/admin/logs', requireAdminSession, async (req, res) => {
    try {
        const filterAction = req.query.action || '';
        const where = filterAction ? 'WHERE action = ?' : '';
        const params = filterAction ? [filterAction, 200] : [200];
        const [logs] = await pool.query(
            `SELECT id, username, action, details, ip_address, created_at FROM operation_logs ${where} ORDER BY created_at DESC LIMIT ?`,
            params
        );
        const [[total]] = await pool.query(`SELECT COUNT(*) AS c FROM operation_logs ${where}`, filterAction ? [filterAction] : []);
        const [types] = await pool.query('SELECT DISTINCT action FROM operation_logs ORDER BY action');
        res.render('admin/logs', {
            username: req.session.adminUsername,
            logs, total: total.c, filterAction,
            actionTypes: types.map(t => t.action)
        });
    } catch (e) {
        res.status(500).send('服务器错误');
    }
});

// ─── 修改管理员密码 ─────────────────────────────────────────────────────

app.get('/admin/password', requireAdminSession, (req, res) => {
    res.render('admin/password', { username: req.session.adminUsername });
});

app.post('/admin/password/change', requireAdminSession, async (req, res) => {
    try {
        const { oldPassword, newPassword } = req.body;
        if (!oldPassword || !newPassword) return res.json({ success: false, message: '请填写完整' });
        if (newPassword.length < 6) return res.json({ success: false, message: '新密码至少 6 位' });
        const [rows] = await pool.query('SELECT password_hash FROM admins WHERE id = ?', [req.session.adminId]);
        if (!rows.length || !verifyPassword(oldPassword, rows[0].password_hash)) {
            return res.json({ success: false, message: '原密码错误' });
        }
        await pool.query('UPDATE admins SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), req.session.adminId]);
        res.json({ success: true, message: '密码已修改，请重新登录' });
    } catch (e) {
        res.json({ success: false, message: '服务器错误' });
    }
});

app.post('/admin/username/change', requireAdminSession, async (req, res) => {
    try {
        const { oldPassword, newUsername } = req.body;
        const r = await changeAdminUsername(req.session.adminId, oldPassword, newUsername);
        if (!r.ok) return res.json({ success: false, message: r.message });
        req.session.adminUsername = String(newUsername).trim();
        res.json({ success: true, message: '用户名已修改' });
    } catch (e) {
        console.error('管理员改用户名错误:', e);
        res.json({ success: false, message: '服务器错误' });
    }
});

// ─── 旧 /mdm/* 路径重定向到 /admin/mdm/* ────────────────────────────────

app.get('/mdm/login', (req, res) => res.redirect(301, '/admin/login'));
app.get('/mdm/logout', (req, res) => res.redirect(301, '/admin/logout'));
app.get('/mdm/', (req, res) => res.redirect(301, '/admin/mdm/'));
app.get('/mdm/cmd_history', (req, res) => res.redirect(301, '/admin/mdm/cmd_history'));
app.get('/mdm/device/:id', (req, res) => res.redirect(301, `/admin/mdm/device/${req.params.id}`));
app.get('/mdm/device/:id/advanced', (req, res) => res.redirect(301, `/admin/mdm/device/${req.params.id}/advanced`));
app.get('/mdm/device/:id/screenshots', (req, res) => res.redirect(301, `/admin/mdm/device/${req.params.id}/screenshots`));
};
