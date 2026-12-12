/*
 * 从 server.js 行 796-842 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * 本模块是 lib 模块：顶层声明即对外 API（见文件末尾的 module.exports）。
 * ⚠️ 若其中包含基于 __dirname 的路径，__dirname 现在指向 DRCServer/lib，
 *    必须改成 path.join(__dirname, '..', ...) 才是原先的目录。
 */
const { pool, verifyPassword } = require('../db');

async function changeAdminUsername(adminId, oldPassword, newUsername) {
    const name = String(newUsername || '').trim();
    if (!oldPassword || !name) return { ok: false, message: '请填写完整' };
    if (name.length < 3 || name.length > 20) return { ok: false, message: '用户名长度应为3-20个字符' };
    if (!/^[\w\u4e00-\u9fa5.-]+$/.test(name)) return { ok: false, message: '用户名包含非法字符' };

    const [rows] = await pool.query('SELECT password_hash, username FROM admins WHERE id = ?', [adminId]);
    if (rows.length === 0) return { ok: false, message: '管理员不存在' };
    if (!verifyPassword(oldPassword, rows[0].password_hash)) {
        return { ok: false, message: '原密码错误' };
    }
    const oldName = rows[0].username;
    if (name === oldName) return { ok: false, message: '新用户名与原用户名相同' };

    // 唯一性检查：管理员表与用户表都不能占用
    const [dupAdmin] = await pool.query('SELECT id FROM admins WHERE username = ? AND id != ?', [name, adminId]);
    if (dupAdmin.length > 0) return { ok: false, message: '用户名已被其他管理员使用' };
    const [dupUser] = await pool.query('SELECT id FROM users WHERE username = ?', [name]);
    if (dupUser.length > 0) return { ok: false, message: '用户名已被用户使用' };
    // 群成员主键 (group_id, username) 冲突检查：新用户名不能已在管理员所在的群里
    const [conflict] = await pool.query(
        `SELECT gm.group_id FROM group_members gm
         JOIN group_members mine ON mine.group_id = gm.group_id AND mine.username = ?
         WHERE gm.username = ? LIMIT 1`,
        [oldName, name]
    );
    if (conflict.length > 0) return { ok: false, message: '新用户名在所属群中已被占用，无法改名' };

    // 事务：改名并同步关联数据（好友/私聊历史保留原名）
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        await conn.query('UPDATE admins SET username = ? WHERE id = ?', [name, adminId]);
        await conn.query('UPDATE users SET username = ? WHERE username = ?', [name, oldName]);
        await conn.query('UPDATE `groups` SET owner_username = ? WHERE owner_username = ?', [name, oldName]);
        await conn.query('UPDATE group_members SET username = ? WHERE username = ?', [name, oldName]);
        await conn.query('UPDATE chat_messages SET username = ? WHERE username = ?', [name, oldName]);
        await conn.commit();
        conn.release();
    } catch (e) {
        await conn.rollback().catch(() => {});
        conn.release();
        console.error('管理员改名事务失败:', e);
        return { ok: false, message: '改名失败，请稍后重试' };
    }
    return { ok: true, message: '用户名已修改，下次登录请使用新用户名' };
}

module.exports = {
    changeAdminUsername
};
