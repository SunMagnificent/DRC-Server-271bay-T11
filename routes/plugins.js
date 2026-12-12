/*
 * 插件目录 API（Android 客户端调用）
 *
 * 只返回「应用信息」——每个插件对应哪些功能开关固定在客户端（DRCManager 的
 * PluginCatalog.kt），后台不配置功能项。后台只维护本表里的应用信息
 * （名称/包名/适配版本/需要的 DRC 版本/说明），见 views/admin/plugins.ejs。
 *
 * ⚠️ 与其它 /api/* 模块一样注册在 app.use(session(...)) **之前**：
 * 本模块用 HMAC token（requireUser）鉴权，不依赖 session。注册位置见 server.js。
 */
const { pool } = require('../db');
const { requireUser } = require('../lib/auth');

module.exports = function registerPluginsApi(app) {
    // 客户端拉取可见插件目录
    app.get('/api/plugins', requireUser, async (req, res) => {
        try {
            const [rows] = await pool.query(
                `SELECT slug, name, package_name, description, icon_url,
                        adapted_version, required_drc_version, module_name, source_url, sort_order
                 FROM plugin_apps
                 WHERE visible = 1
                 ORDER BY sort_order ASC, id ASC`
            );
            res.json({
                success: true,
                plugins: rows.map((r) => ({
                    slug: r.slug,
                    name: r.name,
                    packageName: r.package_name || '',
                    description: r.description || '',
                    iconUrl: r.icon_url || '',
                    adaptedVersion: r.adapted_version || '',
                    requiredDrcVersion: r.required_drc_version || '',
                    moduleName: r.module_name || '',
                    sourceUrl: r.source_url || ''
                }))
            });
        } catch (e) {
            console.error('插件目录查询失败:', e.message);
            res.json({ success: false, message: '服务器错误', plugins: [] });
        }
    });
};
