/*
 * 从 server.js 行 115-445 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerPublicApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool, hashPassword, verifyPassword, ensureUserInDefaultGroup } = require('../db');
const {
    checkLoginLimit,
    recordLoginFailure,
    recordLoginSuccess,
    requireUser,
    signToken
} = require('../lib/auth');

module.exports = function registerPublicApi(app) {
app.post('/api/login', async (req, res) => {
    try {
        const { username, password } = req.body;

        if (!username || !password) {
            return res.json({ success: false, message: '请输入账号和密码' });
        }

        const limitKey = `user:${req.ip}:${username}`;
        const limit = checkLoginLimit(limitKey);
        if (!limit.ok) {
            return res.json({ success: false, message: `尝试次数过多，请 ${limit.retryAfter} 秒后再试` });
        }

        const [users] = await pool.query(
            'SELECT * FROM users WHERE username = ?',
            [username]
        );

        if (users.length === 0) {
            // 管理员账号可直接登录 App（与 Web 端同一账号体系，无需单独切换）
            const [admins] = await pool.query('SELECT * FROM admins WHERE username = ?', [username]);
            if (admins.length === 0) {
                recordLoginFailure(limitKey);
                return res.json({ success: false, message: '账号不存在' });
            }
            const admin = admins[0];
            if (!verifyPassword(password, admin.password_hash)) {
                recordLoginFailure(limitKey);
                return res.json({ success: false, message: '密码错误' });
            }
            await pool.query('UPDATE admins SET last_login = NOW() WHERE id = ?', [admin.id]);
            const adminToken = signToken({ type: 'admin', aid: admin.id, username: admin.username });
            recordLoginSuccess(limitKey);
            await pool.query(
                'INSERT INTO operation_logs (user_id, username, action, ip_address) VALUES (NULL, ?, ?, ?)',
                [admin.username, 'login', req.ip]
            );
            return res.json({
                success: true,
                message: '登录成功',
                data: {
                    userId: admin.id,
                    username: admin.username,
                    token: adminToken,
                    isAdmin: true
                }
            });
        }

        const user = users[0];

        if (!verifyPassword(password, user.password_hash)) {
            recordLoginFailure(limitKey);
            return res.json({ success: false, message: '密码错误' });
        }

        if (!user.is_active) {
            return res.json({ success: false, message: '账号已被禁用' });
        }

        // 检查激活密钥是否过期或禁用
        const [keys] = await pool.query(
            'SELECT expire_date, disabled FROM activation_keys WHERE user_id = ? AND is_used = TRUE ORDER BY used_at DESC LIMIT 1',
            [user.id]
        );

        if (keys.length > 0) {
            if (keys[0].disabled) {
                return res.json({ success: false, message: '密钥已被管理员禁用' });
            }
            if (new Date(keys[0].expire_date) < new Date()) {
                return res.json({ success: false, message: '激活密钥已过期，请续期' });
            }
        }

        // 更新最后登录时间
        await pool.query('UPDATE users SET last_login = NOW() WHERE id = ?', [user.id]);

        // 记录登录日志
        await pool.query(
            'INSERT INTO operation_logs (user_id, username, action, ip_address) VALUES (?, ?, ?, ?)',
            [user.id, username, 'login', req.ip]
        );

        // check if user is also admin
        const [adminCheck] = await pool.query('SELECT id FROM admins WHERE username = ?', [username]);
        const isAdmin = adminCheck.length > 0;

        const tokenPayload = isAdmin
            ? { type: 'admin', aid: adminCheck[0].id, username: user.username }
            : { type: 'user', uid: user.id, username: user.username };
        const token = signToken(tokenPayload);

        // 已有用户也确保在默认群
        await ensureUserInDefaultGroup(user.username);
        recordLoginSuccess(limitKey);

        res.json({
            success: true,
            message: '登录成功',
            data: {
                userId: user.id,
                username: user.username,
                token,
                isAdmin
            }
        });

    } catch (error) {
        console.error('登录错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 2. 用户注册
app.post('/api/register', async (req, res) => {
    try {
        const { username, password, confirmPassword, activationKey } = req.body;

        // 验证输入
        if (!username || !password || !confirmPassword || !activationKey) {
            return res.json({ success: false, message: '请填写所有字段' });
        }

        if (password !== confirmPassword) {
            return res.json({ success: false, message: '两次密码输入不一致' });
        }

        if (username.length < 3 || username.length > 20) {
            return res.json({ success: false, message: '用户名长度应为3-20个字符' });
        }

        if (password.length < 6) {
            return res.json({ success: false, message: '密码长度至少6个字符' });
        }

        // 检查用户名是否已存在
        const [existingUsers] = await pool.query(
            'SELECT id FROM users WHERE username = ?',
            [username]
        );

        if (existingUsers.length > 0) {
            return res.json({ success: false, message: '用户名已被使用' });
        }

        // 验证激活密钥（排除已被禁用的）
        const [keys] = await pool.query(
            'SELECT * FROM activation_keys WHERE key_code = ? AND is_used = FALSE AND (disabled IS NULL OR disabled = FALSE)',
            [activationKey.toUpperCase()]
        );

        if (keys.length === 0) {
            return res.json({ success: false, message: '激活密钥无效或已被使用' });
        }

        const key = keys[0];

        if (key.key_type && key.key_type !== 'activation') {
            return res.json({ success: false, message: '该卡密仅用于续费' });
        }

        // 创建用户
        const hashedPassword = hashPassword(password);
        const [result] = await pool.query(
            'INSERT INTO users (username, password_hash) VALUES (?, ?)',
            [username, hashedPassword]
        );

        const userId = result.insertId;

        // 原子占用密钥，避免并发注册同一密钥
        const [claim] = await pool.query(
            'UPDATE activation_keys SET is_used = TRUE, used_at = NOW(), expire_date = DATE_ADD(NOW(), INTERVAL COALESCE(valid_days, 30) DAY), user_id = ? WHERE id = ? AND is_used = FALSE',
            [userId, key.id]
        );
        if (claim.affectedRows === 0) {
            await pool.query('DELETE FROM users WHERE id = ?', [userId]);
            return res.json({ success: false, message: '激活密钥已被使用，请重试' });
        }

        // 记录注册日志
        await pool.query(
            'INSERT INTO operation_logs (user_id, username, action, ip_address) VALUES (?, ?, ?, ?)',
            [userId, username, 'register', req.ip]
        );

        // 自动加入默认群
        await ensureUserInDefaultGroup(username);

        res.json({
            success: true,
            message: '注册成功，请登录',
            data: { username }
        });

    } catch (error) {
        console.error('注册错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 3. 续期激活密钥
app.post('/api/renew-key', requireUser, async (req, res) => {
    const connection = await pool.getConnection();
    try {
        const activationKey = String(req.body.activationKey || '').trim().toUpperCase();
        if (!activationKey) return res.json({ success: false, message: '请输入续费密钥' });
        if (req.user.type !== 'user') return res.json({ success: false, message: '管理员账号不能兑换用户续费密钥' });
        const userId = req.user.uid;
        await connection.beginTransaction();

        const [keys] = await connection.query(
            'SELECT id, key_type, valid_days FROM activation_keys WHERE key_code = ? AND is_used = FALSE AND (disabled IS NULL OR disabled = FALSE) FOR UPDATE',
            [activationKey]
        );
        if (keys.length === 0) {
            await connection.rollback();
            return res.json({ success: false, message: '续费密钥无效、已使用或已禁用' });
        }
        const key = keys[0];
        if (key.key_type !== 'renewal') {
            await connection.rollback();
            return res.json({ success: false, message: '该密钥仅用于账号激活' });
        }
        const [claim] = await connection.query(
            `UPDATE activation_keys SET is_used = TRUE, used_at = NOW(),
                expire_date = DATE_ADD(GREATEST(NOW(), COALESCE((SELECT expire_date FROM (SELECT expire_date FROM activation_keys WHERE user_id = ? AND is_used = TRUE ORDER BY used_at DESC LIMIT 1) AS current_key), NOW())), INTERVAL COALESCE(valid_days, 30) DAY),
                user_id = ? WHERE id = ? AND is_used = FALSE`,
            [userId, userId, key.id]
        );
        if (claim.affectedRows === 0) throw new Error('密钥已被其他请求使用');
        await connection.query(
            'INSERT INTO operation_logs (user_id, username, action) VALUES (?, ?, ?)',
            [userId, req.user.username, 'renew_key']
        );
        await connection.commit();
        res.json({ success: true, message: `续期成功，增加 ${Math.max(1, Number(key.valid_days) || 30)} 天` });
    } catch (error) {
        await connection.rollback().catch(() => {});
        console.error('续期错误:', error);
        res.json({ success: false, message: '服务器错误' });
    } finally { connection.release(); }
});

// 4. 获取最新公告
app.get('/api/announcement', async (req, res) => {
    try {
        const [announcements] = await pool.query(
            'SELECT id, title, content, version, show_always, update_type, update_version_code, update_url, update_title, priority, color FROM announcements WHERE is_active = TRUE ORDER BY priority DESC, publish_date DESC, id DESC LIMIT 50'
        );
        announcements.forEach((ann) => { ann.show_always = !!ann.show_always; });
        res.json({
            success: true,
            data: announcements
        });

    } catch (error) {
        console.error('获取公告错误:', error);
        res.json({ success: false, message: '服务器错误' });
    }
});

// 5. 检查用户权限（仅本人或管理员可查）
app.get('/api/check-permission/:username/:permission', requireUser, async (req, res) => {
    try {
        const { username, permission } = req.params;
        if (username !== req.user.username && req.user.type !== 'admin') {
            return res.json({ success: false, hasPermission: false });
        }

        const [users] = await pool.query(
            'SELECT id FROM users WHERE username = ?',
            [username]
        );

        if (users.length === 0) {
            return res.json({ success: false, hasPermission: false });
        }

        const [permissions] = await pool.query(
            'SELECT id FROM permissions WHERE user_id = ? AND permission_name = ?',
            [users[0].id, permission]
        );

        res.json({
            success: true,
            hasPermission: permissions.length > 0
        });

    } catch (error) {
        console.error('检查权限错误:', error);
        res.json({ success: false, hasPermission: false });
    }
});
};
