/*
 * 从 server.js 行 138-192 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 registerFriendsApi() 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系，
 * 以及 app.use(session(...)) 只对之后注册的路由生效），
 * 因此不要随意调整调用位置。
 */
const { pool } = require('../db');
const { requireUser } = require('../lib/auth');

module.exports = function registerFriendsApi(app) {
app.post('/api/friends/request', requireUser, async (req, res) => {
    try {
        const { toUsername } = req.body;
        if (!toUsername || toUsername === req.user.username) {
            return res.json({ success: false, message: '无效的目标用户' });
        }
        const [targets] = await pool.query('SELECT id FROM users WHERE username = ?', [toUsername]);
        if (targets.length === 0) {
            const [admins] = await pool.query('SELECT id FROM admins WHERE username = ?', [toUsername]);
            if (admins.length === 0) return res.json({ success: false, message: '用户不存在' });
        }

        await pool.query(
            'INSERT INTO friend_requests (from_username, to_username, status) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE status = ?',
            [req.user.username, toUsername, 'pending', 'pending']
        );
        res.json({ success: true, message: '好友请求已发送' });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

app.get('/api/friends/requests', requireUser, async (req, res) => {
    try {
        const [reqs] = await pool.query(
            'SELECT id, from_username, status, created_at FROM friend_requests WHERE to_username = ? AND status = ? ORDER BY created_at DESC',
            [req.user.username, 'pending']
        );
        res.json({ success: true, data: reqs });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

app.post('/api/friends/respond', requireUser, async (req, res) => {
    try {
        const { requestId, accept } = req.body;
        const status = accept ? 'accepted' : 'rejected';
        const [r] = await pool.query('UPDATE friend_requests SET status = ? WHERE id = ? AND to_username = ?',
            [status, requestId, req.user.username]);
        if (r.affectedRows === 0) return res.json({ success: false, message: '请求不存在' });
        res.json({ success: true, message: accept ? '已添加好友' : '已拒绝' });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});

app.get('/api/friends/list', requireUser, async (req, res) => {
    try {
        const [friends] = await pool.query(
            `SELECT CASE WHEN from_username = ? THEN to_username ELSE from_username END AS username, created_at
             FROM friend_requests WHERE status = 'accepted' AND (from_username = ? OR to_username = ?) ORDER BY created_at DESC`,
            [req.user.username, req.user.username, req.user.username]
        );
        // 附加 is_admin 标记
        const [admins] = await pool.query('SELECT username FROM admins');
        const adminSet = new Set(admins.map(a => a.username));
        const list = friends.map(f => ({ ...f, isAdmin: adminSet.has(f.username) }));
        res.json({ success: true, data: list });
    } catch (e) { res.json({ success: false, message: '服务器错误' }); }
});
};
