/*
 * 插件目录管理页（管理后台）
 *
 * 「插件」页在 App 里展示的应用信息由本页维护。功能清单不在后台配置 ——
 * 它固定写在客户端 DRCManager 的 PluginCatalog.kt 里（见 routes/plugins.js 顶部说明）。
 *
 * ⚠️ 依赖 session（requireAdminSession），必须注册在 app.use(session(...)) 之后，
 * 位置见 server.js 的「管理员聊天」分区附近。
 */
const { pool } = require('../db');
const { requireAdminSession } = require('../lib/mdm-helpers');

const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;

// 表单字段 → 数据列
function readForm(body) {
    return {
        slug: String(body.slug || '').trim(),
        name: String(body.name || '').trim(),
        package_name: String(body.packageName || '').trim(),
        description: String(body.description || '').trim(),
        icon_url: String(body.iconUrl || '').trim(),
        adapted_version: String(body.adaptedVersion || '').trim(),
        required_drc_version: String(body.requiredDrcVersion || '').trim(),
        module_name: String(body.moduleName || '').trim(),
        source_url: String(body.sourceUrl || '').trim(),
        sort_order: Number.parseInt(body.sortOrder, 10) || 0,
        visible: body.visible ? 1 : 0
    };
}

module.exports = function registerAdminPlugins(app) {
    app.get('/admin/plugins', requireAdminSession, async (req, res) => {
        try {
            const [plugins] = await pool.query('SELECT * FROM plugin_apps ORDER BY sort_order ASC, id ASC');
            res.render('admin/plugins', { username: req.session.adminUsername, plugins });
        } catch (e) {
            console.error('插件目录页面渲染失败:', e.message);
            res.status(500).send('服务器错误');
        }
    });

    // 新增（无 id）或更新（有 id）
    app.post('/admin/plugins/save', requireAdminSession, async (req, res) => {
        const form = readForm(req.body);
        const id = Number.parseInt(req.body.id, 10) || 0;
        if (!SLUG_PATTERN.test(form.slug)) {
            return res.json({ success: false, message: '标识（slug）只能用小写字母/数字/下划线/短横线，2~64 位' });
        }
        if (!form.name) return res.json({ success: false, message: '请填写应用名称' });

        try {
            if (id > 0) {
                await pool.query(
                    `UPDATE plugin_apps SET
                        slug = ?, name = ?, package_name = ?, description = ?, icon_url = ?,
                        adapted_version = ?, required_drc_version = ?, module_name = ?, source_url = ?,
                        sort_order = ?, visible = ?
                     WHERE id = ?`,
                    [form.slug, form.name, form.package_name, form.description, form.icon_url,
                        form.adapted_version, form.required_drc_version, form.module_name, form.source_url,
                        form.sort_order, form.visible, id]
                );
                await logAction(req, 'plugin_update', `${form.slug} / ${form.name}`);
                return res.json({ success: true, message: '已保存' });
            }

            const [exists] = await pool.query('SELECT id FROM plugin_apps WHERE slug = ?', [form.slug]);
            if (exists.length > 0) {
                return res.json({ success: false, message: `标识 ${form.slug} 已存在` });
            }
            await pool.query(
                `INSERT INTO plugin_apps
                    (slug, name, package_name, description, icon_url, adapted_version,
                     required_drc_version, module_name, source_url, sort_order, visible)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [form.slug, form.name, form.package_name, form.description, form.icon_url,
                    form.adapted_version, form.required_drc_version, form.module_name, form.source_url,
                    form.sort_order, form.visible]
            );
            await logAction(req, 'plugin_create', `${form.slug} / ${form.name}`);
            res.json({ success: true, message: '已新增' });
        } catch (e) {
            console.error('插件目录保存失败:', e.message);
            res.json({ success: false, message: '服务器错误' });
        }
    });

    app.post('/admin/plugins/delete', requireAdminSession, async (req, res) => {
        const id = Number.parseInt(req.body.id, 10) || 0;
        if (!id) return res.json({ success: false, message: '缺少插件 ID' });
        try {
            const [rows] = await pool.query('SELECT slug FROM plugin_apps WHERE id = ?', [id]);
            if (rows.length === 0) return res.json({ success: false, message: '插件不存在' });
            await pool.query('DELETE FROM plugin_apps WHERE id = ?', [id]);
            await logAction(req, 'plugin_delete', rows[0].slug);
            res.json({ success: true, message: '已删除' });
        } catch (e) {
            console.error('插件目录删除失败:', e.message);
            res.json({ success: false, message: '服务器错误' });
        }
    });
};

// 操作日志（失败不影响主流程）
async function logAction(req, action, details) {
    try {
        await pool.query(
            'INSERT INTO operation_logs (username, action, details, ip_address) VALUES (?, ?, ?, ?)',
            [req.session.adminUsername || 'admin', action, details, req.ip]
        );
    } catch (_) {
    }
}
