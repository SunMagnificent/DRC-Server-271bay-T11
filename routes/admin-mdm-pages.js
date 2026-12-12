/*
 * 从 server.js 行 1762-2100 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 register(app) 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系），
 * 因此不要随意调整调用位置。
 */
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');
const { MDM_SS_DIR, LOCAL_LOG_DIR } = require('../lib/mdm-paths');
const {
    mdmIsOnline,
    mdmFmtTime,
    formatFileSize,
    isSafeLocalLogName,
    requireAdminSession
} = require('../lib/mdm-helpers');

module.exports = function registerAdminMdmPages(app) {
app.get('/admin/mdm/', requireAdminSession, async (req, res) => {
    try {
        const [devices] = await pool.query('SELECT * FROM mdm_devices ORDER BY last_online DESC');
        const [userInfoRows] = await pool.query('SELECT * FROM mdm_user_info');
        const [appCounts] = await pool.query('SELECT device_id, COUNT(*) AS cnt FROM mdm_apps GROUP BY device_id');

        const uiMap = {};
        userInfoRows.forEach(r => { uiMap[r.device_id] = r; });
        const acMap = {};
        appCounts.forEach(r => { acMap[r.device_id] = parseInt(r.cnt); });

        const dl = devices.map(dev => {
            const ui = uiMap[dev.device_id] || {};
            const on = mdmIsOnline(dev.last_online);
            return {
                id: dev.device_id,
                name: ui.nick_name || dev.device_name || dev.model || '未知',
                model: dev.model || '',
                brand: dev.brand || '',
                android_version: dev.android_version || '',
                is_online: on,
                last_online_ts: parseInt(dev.last_online) || 0,
                last_online: mdmFmtTime(dev.last_online),
                account: ui.account || '',
                className: ui.class_name || '',
                schoolName: ui.school_name || '',
                app_count: acMap[dev.device_id] || 0,
                host_package: dev.host_package || '',
                current_app: dev.current_app || '',
                current_app_name: dev.current_app_name || '',
                current_app_at: parseInt(dev.current_app_at) || 0
            };
        });

        // 默认按账号合并同一台真机（签名切换/多用户会导致 ANDROID_ID 不同），可切换到原始记录
        let shown = dl;
        if (req.query.view !== 'all') {
            const mergedMap = new Map();
            for (const d of dl) {
                const key = (d.account || '').trim() || d.id;
                const prev = mergedMap.get(key);
                if (!prev) {
                    mergedMap.set(key, { ...d, merged_ids: d.id, merged_count: 1 });
                } else {
                    prev.merged_count += 1;
                    prev.merged_ids += ',' + d.id;
                    if ((d.last_online_ts || 0) > (prev.last_online_ts || 0)) {
                        Object.assign(prev, d);
                    }
                }
            }
            shown = Array.from(mergedMap.values());
        }
        shown.sort((a, b) => b.is_online - a.is_online || a.name.localeCompare(b.name));

        res.render('admin/mdm/index', {
            devices: shown,
            total: shown.length,
            raw_total: dl.length,
            online_count: shown.filter(d => d.is_online).length,
            view_all: req.query.view === 'all',
            username: req.session.adminUsername
        });
    } catch (e) {
        console.error('MDM index error:', e);
        res.status(500).send('服务器错误');
    }
});

app.get('/admin/mdm/device/:id', requireAdminSession, async (req, res) => {
    try {
        const did = req.params.id;
        const [devs] = await pool.query('SELECT * FROM mdm_devices WHERE device_id = ?', [did]);
        if (!devs.length) return res.status(404).send('设备不存在');
        const dev = devs[0];

        const [uis] = await pool.query('SELECT * FROM mdm_user_info WHERE device_id = ?', [did]);
        const ui = uis[0] || {};
        const [apps] = await pool.query('SELECT * FROM mdm_apps WHERE device_id = ?', [did]);
        const [results] = await pool.query(
            'SELECT * FROM mdm_command_results WHERE device_id = ? ORDER BY timestamp DESC LIMIT 10', [did]
        );
        const cmdHistory = results.map(r => ({
            ...r,
            time_str: mdmFmtTime(r.timestamp),
            result: (r.result || '').substring(0, 60)
        }));

        let screenshotPath = null;
        const ssDir = path.join(MDM_SS_DIR, did);
        if (fs.existsSync(ssDir)) {
            const files = fs.readdirSync(ssDir).filter(f => f.endsWith('.png')).sort().reverse();
            if (files.length) screenshotPath = `/admin/mdm/screenshots/${did}/${files[0]}`;
        }

        res.render('admin/mdm/device', {
            device_id: did,
            device: dev,
            user_info: ui,
            apps,
            is_online: mdmIsOnline(dev.last_online),
            last_online: mdmFmtTime(dev.last_online),
            current_app_time: dev.current_app_at ? mdmFmtTime(dev.current_app_at) : '',
            screenshot_path: screenshotPath,
            cmd_history: cmdHistory,
            username: req.session.adminUsername
        });
    } catch (e) {
        console.error('MDM device error:', e);
        res.status(500).send('服务器错误');
    }
});

app.get('/admin/mdm/device/:id/advanced', requireAdminSession, async (req, res) => {
    try {
        const did = req.params.id;
        const [devs] = await pool.query('SELECT * FROM mdm_devices WHERE device_id = ?', [did]);
        if (!devs.length) return res.status(404).send('设备不存在');
        res.render('admin/mdm/advanced', {
            device_id: did,
            device: devs[0],
            username: req.session.adminUsername
        });
    } catch (e) {
        res.status(500).send('服务器错误');
    }
});

app.get('/admin/mdm/device/:id/screenshots', requireAdminSession, (req, res) => {
    const did = req.params.id;
    const ssDir = path.join(MDM_SS_DIR, did);
    let screenshots = [];
    if (fs.existsSync(ssDir)) {
        const files = fs.readdirSync(ssDir).filter(f => f.endsWith('.png')).sort().reverse().slice(0, 50);
        screenshots = files.map(f => ({
            filename: f,
            url: `/admin/mdm/screenshots/${did}/${f}`,
            time: f.replace('screenshot_', '').replace('.png', '')
        }));
    }
    res.render('admin/mdm/screenshots', {
        device_id: did,
        screenshots,
        username: req.session.adminUsername
    });
});

app.get('/admin/mdm/cmd_history', requireAdminSession, async (req, res) => {
    try {
        const [results] = await pool.query(
            'SELECT * FROM mdm_command_results ORDER BY timestamp DESC LIMIT 200'
        );
        const rs = results.map(r => ({
            ...r,
            time_str: mdmFmtTime(r.timestamp),
            result: String(r.result || '').substring(0, 200)
        }));
        res.render('admin/mdm/cmd_history', { results: rs, username: req.session.adminUsername });
    } catch (e) {
        console.error('mdm cmd_history error:', e);
        res.status(500).send('服务器错误: ' + e.message);
    }
});

app.get('/admin/mdm/logs', requireAdminSession, async (req, res) => {
    try {
        const deviceFilter = String(req.query.device || '').trim();
        const typeFilter = String(req.query.type || '').trim();
        // 默认只渲染 20 条，避免一次性把上万条日志吐给浏览器导致页面卡死。
        const DEFAULT_PAGE_SIZE = 20;
        const MAX_PAGE_SIZE = 200;
        let limit = parseInt(req.query.limit, 10);
        if (!Number.isFinite(limit) || limit <= 0) limit = DEFAULT_PAGE_SIZE;
        limit = Math.min(limit, MAX_PAGE_SIZE);

        const where = [];
        const params = [];
        if (deviceFilter) { where.push('e.device_id = ?'); params.push(deviceFilter); }
        if (typeFilter) { where.push('e.event_type = ?'); params.push(typeFilter); }
        const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
        const mdmWhere = [
            ...where,
            "NOT (e.event_type = 'blocked_command' OR e.event_type LIKE 'blocked\\_%')"
        ];
        const mdmWhereSql = 'WHERE ' + mdmWhere.join(' AND ');

        // 拦截日志：只取前 limit 条
        const [blockedLogs] = await pool.query(`
            SELECT e.*, u.nick_name, u.class_name, u.school_name, d.device_name, d.model
            FROM (
                SELECT id, device_id, event_type, title, detail, level, created
                FROM mdm_blocked_events
                UNION ALL
                SELECT id, device_id, event_type, title, detail, level, created
                FROM mdm_event_logs
                WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
            ) e
            LEFT JOIN mdm_user_info u ON u.device_id = e.device_id
            LEFT JOIN mdm_devices d ON d.device_id = e.device_id
            ${whereSql}
            ORDER BY e.created DESC, e.id DESC LIMIT ?`, [...params, limit]);

        // MDM 通信日志：只取前 limit 条
        const [mdmLogs] = await pool.query(`
            SELECT e.*, u.nick_name, u.class_name, u.school_name, d.device_name, d.model
            FROM mdm_event_logs e
            LEFT JOIN mdm_user_info u ON u.device_id = e.device_id
            LEFT JOIN mdm_devices d ON d.device_id = e.device_id
            ${mdmWhereSql}
            ORDER BY e.created DESC, e.id DESC LIMIT ?`, [...params, limit]);

        // 命中筛选条件时的累计总数（用于「显示前 N 条 / 共 M 条」）
        const [blockedTotalRows] = await pool.query(`
            SELECT COUNT(*) AS c FROM (
                SELECT id, device_id, event_type FROM mdm_blocked_events
                UNION ALL
                SELECT id, device_id, event_type FROM mdm_event_logs
                WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
            ) e ${whereSql}`, params);
        const [mdmTotalRows] = await pool.query(
            `SELECT COUNT(*) AS c FROM mdm_event_logs e ${mdmWhereSql}`, params);

        const [types] = await pool.query(`
            SELECT DISTINCT event_type FROM (
                SELECT event_type FROM mdm_blocked_events
                UNION
                SELECT event_type FROM mdm_event_logs
                WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
                UNION
                SELECT event_type FROM mdm_event_logs
                WHERE NOT (event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%')
            ) t ORDER BY event_type`);
        const [deviceRows] = await pool.query(`
            SELECT d.device_id, d.device_name, d.model, u.nick_name, u.class_name, u.school_name
            FROM mdm_devices d
            LEFT JOIN mdm_user_info u ON u.device_id = d.device_id
            ORDER BY d.last_online DESC`);
        const [blockedCountRows] = await pool.query(`
            SELECT event_type, COUNT(*) AS c FROM (
                SELECT event_type FROM mdm_blocked_events
                UNION ALL
                SELECT event_type FROM mdm_event_logs
                WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
            ) blocked GROUP BY event_type`);
        const [logCountRows] = await pool.query("SELECT event_type, COUNT(*) AS c FROM mdm_event_logs WHERE NOT (event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%') GROUP BY event_type");
        const [cmdResults] = await pool.query(`
            SELECT r.*, u.nick_name, d.device_name
            FROM mdm_command_results r
            LEFT JOIN mdm_user_info u ON u.device_id = r.device_id
            LEFT JOIN mdm_devices d ON d.device_id = r.device_id
            ORDER BY r.timestamp DESC, r.id DESC LIMIT 100`);

        const counts = {};
        let blockedTotal = 0;
        let mdmTotal = 0;
        blockedCountRows.forEach(r => { counts[r.event_type] = parseInt(r.c); blockedTotal += parseInt(r.c); });
        logCountRows.forEach(r => { counts[r.event_type] = (counts[r.event_type] || 0) + parseInt(r.c); mdmTotal += parseInt(r.c); });

        res.render('admin/mdm/logs', {
            blockedLogs: blockedLogs.map(r => ({
                ...r,
                time_str: mdmFmtTime(r.created),
                detail: String(r.detail || '')
            })),
            mdmLogs: mdmLogs.map(r => ({
                ...r,
                time_str: mdmFmtTime(r.created),
                detail: String(r.detail || '')
            })),
            types: types.map(t => t.event_type),
            devices: deviceRows,
            counts,
            total: blockedTotal + mdmTotal,
            pageSize: limit,
            blockedTotal: parseInt(blockedTotalRows[0].c) || 0,
            mdmTotal: parseInt(mdmTotalRows[0].c) || 0,
            deviceFilter,
            typeFilter,
            cmdResults: cmdResults.map(r => ({
                ...r,
                time_str: mdmFmtTime(r.timestamp),
                result: String(r.result || '').substring(0, 200)
            })),
            username: req.session.adminUsername
        });
    } catch (e) {
        console.error('MDM logs error:', e);
        res.status(500).send('服务器错误: ' + e.message);
    }
});

// 日志增量分页接口：每次最多返回 200 条，避免一次拉上万条把浏览器卡死。
app.get('/api/admin/mdm/logs', requireAdminSession, async (req, res) => {
    try {
        const kind = String(req.query.kind || 'mdm');
        const MAX_PAGE_SIZE = 200;
        let limit = parseInt(req.query.limit, 10);
        if (!Number.isFinite(limit) || limit <= 0) limit = 20;
        limit = Math.min(limit, MAX_PAGE_SIZE);
        const before = String(req.query.before || '').trim();
        const deviceFilter = String(req.query.device || '').trim();
        const typeFilter = String(req.query.type || '').trim();

        const where = [];
        const params = [];
        if (deviceFilter) { where.push('e.device_id = ?'); params.push(deviceFilter); }
        if (typeFilter) { where.push('e.event_type = ?'); params.push(typeFilter); }
        if (before && /^\d{1,20}$/.test(before)) { where.push('e.id < ?'); params.push(before); }

        let sql;
        if (kind === 'blocked') {
            where.push("(e.event_type = 'blocked_command' OR e.event_type LIKE 'blocked\\_%')");
            sql = `
                SELECT e.*, u.nick_name, u.class_name, u.school_name, d.device_name, d.model
                FROM (
                    SELECT id, device_id, event_type, title, detail, level, created
                    FROM mdm_blocked_events
                    UNION ALL
                    SELECT id, device_id, event_type, title, detail, level, created
                    FROM mdm_event_logs
                    WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
                ) e
                LEFT JOIN mdm_user_info u ON u.device_id = e.device_id
                LEFT JOIN mdm_devices d ON d.device_id = e.device_id
                WHERE ${where.join(' AND ')}
                ORDER BY e.created DESC, e.id DESC LIMIT ?`;
        } else {
            where.push("NOT (e.event_type = 'blocked_command' OR e.event_type LIKE 'blocked\\_%')");
            sql = `
                SELECT e.*, u.nick_name, u.class_name, u.school_name, d.device_name, d.model
                FROM mdm_event_logs e
                LEFT JOIN mdm_user_info u ON u.device_id = e.device_id
                LEFT JOIN mdm_devices d ON d.device_id = e.device_id
                WHERE ${where.join(' AND ')}
                ORDER BY e.created DESC, e.id DESC LIMIT ?`;
        }

        const [rows] = await pool.query(sql, [...params, limit]);
        res.json({
            success: true,
            data: rows.map(r => ({
                id: r.id,
                device_id: r.device_id,
                event_type: r.event_type,
                title: r.title,
                detail: String(r.detail || ''),
                level: r.level,
                device_label: r.nick_name || r.device_name || r.device_id,
                school_name: r.school_name || '',
                class_name: r.class_name || '',
                time_str: mdmFmtTime(r.created)
            })),
            has_more: rows.length === limit
        });
    } catch (e) {
        console.error('MDM logs api error:', e);
        res.json({ success: false, error: e.message });
    }
});

app.get('/admin/mdm/local_logs', requireAdminSession, async (req, res) => {
    try {
        const deviceFilter = String(req.query.device || '').trim();
        const [deviceRows] = await pool.query(`
            SELECT d.device_id, d.device_name, d.model, u.nick_name, u.class_name, u.school_name, u.account
            FROM mdm_devices d
            LEFT JOIN mdm_user_info u ON u.device_id = d.device_id
            ORDER BY d.last_online DESC`);

        let files;
        if (deviceFilter && /^[\w.-]+$/.test(deviceFilter) && deviceFilter !== '.' && deviceFilter !== '..') {
            [files] = await pool.query(`
                SELECT l.*, u.nick_name, u.class_name, u.school_name, d.device_name
                FROM mdm_local_logs l
                LEFT JOIN mdm_user_info u ON u.device_id = l.device_id
                LEFT JOIN mdm_devices d ON d.device_id = l.device_id
                WHERE l.device_id = ?
                ORDER BY l.file_mtime DESC, l.file_name DESC LIMIT 500`, [deviceFilter]);
        } else {
            [files] = await pool.query(`
                SELECT l.*, u.nick_name, u.class_name, u.school_name, d.device_name
                FROM mdm_local_logs l
                LEFT JOIN mdm_user_info u ON u.device_id = l.device_id
                LEFT JOIN mdm_devices d ON d.device_id = l.device_id
                ORDER BY l.uploaded_at DESC, l.device_id ASC, l.file_mtime DESC LIMIT 1000`);
        }

        res.render('admin/mdm/local_logs', {
            username: req.session.adminUsername,
            devices: deviceRows,
            files: files.map(f => ({
                ...f,
                size_text: formatFileSize(f.file_size),
                mtime_str: mdmFmtTime(f.file_mtime),
                uploaded_str: mdmFmtTime(f.uploaded_at)
            })),
            deviceFilter
        });
    } catch (e) {
        console.error('MDM local logs error:', e);
        res.status(500).send('服务器错误: ' + e.message);
    }
});

app.get('/admin/mdm/local_logs/download', requireAdminSession, async (req, res) => {
    try {
        const device = String(req.query.device || '');
        const file = String(req.query.file || '');
        if (!/^[\w.-]+$/.test(device) || device === '.' || device === '..' || !isSafeLocalLogName(file)) {
            return res.status(400).send('Invalid');
        }
        const [rows] = await pool.query(
            'SELECT file_name FROM mdm_local_logs WHERE device_id = ? AND file_name = ? AND has_content = 1',
            [device, file]
        );
        if (!rows.length) return res.status(404).send('Not found');
        const filePath = path.join(LOCAL_LOG_DIR, device, file);
        if (!fs.existsSync(filePath)) return res.status(404).send('Content not uploaded');
        res.download(filePath, file);
    } catch (e) {
        console.error('MDM local log download error:', e);
        res.status(500).send('服务器错误: ' + e.message);
    }
});

app.get('/admin/mdm/screenshots/:id/:filename', requireAdminSession, (req, res) => {
    const { id, filename } = req.params;
    if (!/^[\w.-]+$/.test(filename) || !/^[\w.-]+$/.test(id)) return res.status(400).send('Invalid');
    const filePath = path.join(MDM_SS_DIR, id, filename);
    if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
    res.sendFile(filePath);
});

// ─── 实时屏幕查看 ───
app.get('/admin/mdm/device/:id/live', requireAdminSession, (req, res) => {
    res.render('admin/mdm/live', { deviceId: req.params.id, username: req.session.adminUsername });
});
};
