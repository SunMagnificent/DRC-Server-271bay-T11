/*
 * 从 server.js 行 1767-2224 抽取。
 * 正文为字节级剪切，未做任何改写。
 *
 * ⚠️ 本模块通过 register(app) 在 server.js 的**原位置**被调用 ——
 * Express 的路由注册顺序会影响匹配结果（例如 GET / 与 /admin/* 的关系），
 * 因此不要随意调整调用位置。
 */
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');
const { requireUser, requireAdmin, signToken } = require('../lib/auth');
const { MDM_SS_DIR, LOCAL_LOG_DIR } = require('../lib/mdm-paths');
const {
    mdmIsOnline,
    mdmFmtTime,
    formatFileSize,
    isSafeLocalLogName,
    requireAdminSession,
    requireMdmLogin,
    requireAdminOrMdmLogin
} = require('../lib/mdm-helpers');
const { clients, findDeviceClient } = require('../lib/ws-registry');
const { translateToShell, validateMdmCommand } = require('../lib/mdm-commands');

module.exports = function registerMdmApi(app) {
app.post('/api/mdm/devices/report', requireUser, async (req, res) => {
    try {
        const d = req.body;
        if (!d || !d.device_id) return res.json({ success: false, error: 'No device_id' });
        await pool.query(`
            INSERT INTO mdm_devices (device_id, device_name, model, brand, android_version, host_package, last_online)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                device_name = VALUES(device_name), model = VALUES(model), brand = VALUES(brand),
                android_version = VALUES(android_version), host_package = VALUES(host_package),
                last_online = VALUES(last_online)
        `, [d.device_id, d.device_name || '', d.model || '', d.brand || '',
            d.android_version || '', d.host_package || '', Date.now()]);
        res.json({ success: true });
    } catch (e) {
        console.error('MDM report device error:', e);
        res.json({ success: false, error: e.message });
    }
});

app.post('/api/mdm/devices/heartbeat', requireUser, async (req, res) => {
    try {
        const { device_id, current_app, current_app_name } = req.body;
        if (!device_id) return res.json({ success: false });
        const now = Date.now();
        // 设备侧只在「前台应用发生变化」时才带上这两个字段，避免无谓流量
        if (current_app) {
            await pool.query(
                'UPDATE mdm_devices SET last_online = ?, current_app = ?, current_app_name = ?, current_app_at = ? WHERE device_id = ?',
                [now, String(current_app).slice(0, 160), String(current_app_name || '').slice(0, 160), now, device_id]
            );
        } else {
            await pool.query('UPDATE mdm_devices SET last_online = ? WHERE device_id = ?', [now, device_id]);
        }
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false });
    }
});

app.post('/api/mdm/devices/userinfo', requireUser, async (req, res) => {
    try {
        const { device_id, user_info: ui = {} } = req.body;
        if (!device_id) return res.json({ success: false });
        await pool.query(`
            INSERT INTO mdm_user_info (device_id, account, nick_name, class_name, school_name)
            VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                account = VALUES(account), nick_name = VALUES(nick_name),
                class_name = VALUES(class_name), school_name = VALUES(school_name)
        `, [device_id, ui.account || '', ui.nickName || '', ui.className || '', ui.schoolName || '']);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false });
    }
});

app.post('/api/mdm/devices/apps', requireUser, async (req, res) => {
    try {
        const { device_id, apps = [] } = req.body;
        if (!device_id) return res.json({ success: false });
        await pool.query('DELETE FROM mdm_apps WHERE device_id = ?', [device_id]);
        if (apps.length) {
            const vals = apps.map(a => [device_id, a.app_name || '', a.package_name || '']);
            await pool.query('INSERT INTO mdm_apps (device_id, app_name, package_name) VALUES ?', [vals]);
        }
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false });
    }
});

app.post('/api/mdm/events/report', requireUser, async (req, res) => {
    try {
        const { device_id, events = [] } = req.body;
        if (!device_id || !/^[\w.-]+$/.test(device_id) || device_id === '.' || device_id === '..') {
            return res.json({ success: false, error: 'Invalid device_id' });
        }
        if (!Array.isArray(events) || events.length === 0) return res.json({ success: true, count: 0 });

        const now = Date.now();
        const blockedVals = [];
        const logVals = [];
        for (const e of events.slice(0, 500)) {
            const type = String(e.event_type || e.type || 'blocked_command').substring(0, 50);
            const title = String(e.title || '').substring(0, 200);
            const detail = String(e.detail || e.result || '').substring(0, 4000);
            const level = String(e.level || 'info').substring(0, 10);
            const created = parseInt(e.created || e.time || now) || now;
            const row = [device_id, type, title, detail, level, created];
            if (type === 'blocked_command' || type.startsWith('blocked_')) {
                blockedVals.push(row);
            } else {
                logVals.push(row);
            }
        }

        if (blockedVals.length) {
            await pool.query(
                'INSERT INTO mdm_blocked_events (device_id, event_type, title, detail, level, created) VALUES ?',
                [blockedVals]
            );
        }
        if (logVals.length) {
            await pool.query(
                'INSERT INTO mdm_event_logs (device_id, event_type, title, detail, level, created) VALUES ?',
                [logVals]
            );
            // 日志永久累计保留，不再做 20000 条裁剪（页面默认只显示 20 条，靠索引分页）
        }
        res.json({ success: true, count: blockedVals.length + logVals.length, blocked: blockedVals.length, mdm_logs: logVals.length });
    } catch (e) {
        console.error('MDM events report error:', e);
        res.json({ success: false, error: e.message });
    }
});

app.post('/api/mdm/local_logs/report', requireUser, async (req, res) => {
    try {
        const { device_id, files = [] } = req.body;
        if (!device_id || !/^[\w.-]+$/.test(device_id) || device_id === '.' || device_id === '..') {
            return res.json({ success: false, error: 'Invalid device_id' });
        }
        if (!Array.isArray(files) || files.length === 0) return res.json({ success: true, count: 0 });

        const now = Date.now();
        let count = 0;
        const validNames = [];
        for (const f of files.slice(0, 200)) {
            const fileName = String(f.file_name || '');
            if (!isSafeLocalLogName(fileName)) continue;
            validNames.push(fileName);

            const dir = path.join(LOCAL_LOG_DIR, device_id);
            let fileSize = Math.min(parseInt(f.file_size, 10) || 0, 50 * 1024 * 1024);
            const fileMtime = parseInt(f.file_mtime, 10) || 0;
            let hasContent = 0;

            if (typeof f.content === 'string' && f.content.length) {
                if (Buffer.byteLength(f.content, 'utf8') > 5 * 1024 * 1024) continue;
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, fileName), f.content, 'utf8');
                fileSize = Buffer.byteLength(f.content, 'utf8');
                hasContent = 1;
            } else if (typeof f.content_base64 === 'string' && f.content_base64.length) {
                const buf = Buffer.from(f.content_base64, 'base64');
                if (buf.length > 5 * 1024 * 1024) continue;
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(path.join(dir, fileName), buf);
                fileSize = buf.length;
                hasContent = 1;
            }

            await pool.query(`
                INSERT INTO mdm_local_logs
                    (device_id, file_name, file_size, file_mtime, has_content, uploaded_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    file_size = VALUES(file_size),
                    file_mtime = VALUES(file_mtime),
                    has_content = IF(VALUES(has_content) = 1, 1, has_content),
                    uploaded_at = VALUES(uploaded_at)
            `, [device_id, fileName, fileSize, fileMtime, hasContent, now]);
            count++;
        }
        if (validNames.length) {
            const placeholders = validNames.map(() => '?').join(',');
            await pool.query(
                `DELETE FROM mdm_local_logs WHERE device_id = ? AND file_name NOT IN (${placeholders})`,
                [device_id, ...validNames]
            );
            const dir = path.join(LOCAL_LOG_DIR, device_id);
            if (fs.existsSync(dir)) {
                for (const f of fs.readdirSync(dir)) {
                    if (!validNames.includes(f)) {
                        try { fs.unlinkSync(path.join(dir, f)); } catch (_) {}
                    }
                }
            }
        }
        res.json({ success: true, count });
    } catch (e) {
        console.error('MDM local logs report error:', e);
        res.json({ success: false, error: e.message });
    }
});

app.get('/api/mdm/commands', requireUser, async (req, res) => {
    try {
        const did = req.query.device_id;
        if (!did) return res.json({ success: false, error: 'No device_id' });

        const [executed] = await pool.query('SELECT cmd_id FROM mdm_command_results WHERE device_id = ?', [did]);
        const exIds = new Set(executed.map(r => r.cmd_id));

        const cutoff = Date.now() - 86400000;
        const [commands] = await pool.query(
            'SELECT * FROM mdm_commands WHERE created > ? ORDER BY created ASC', [cutoff]
        );

        const pending = commands
            .filter(c => !exIds.has(c.id) && (c.target === 'all' || c.target === did))
            .map(c => ({
                ...c,
                params: (() => { try { return JSON.parse(c.params || '{}'); } catch { return {}; } })()
            }));

        res.json({ success: true, data: pending });
    } catch (e) {
        console.error('MDM get commands error:', e);
        res.json({ success: false, error: e.message });
    }
});

app.post('/api/mdm/commands/report', requireUser, async (req, res) => {
    try {
        const { cmd_id, device_id, success: ok, result, timestamp } = req.body;
        if (!cmd_id || !device_id) return res.json({ success: false });
        if (!/^[\w.-]+$/.test(device_id) || device_id === '.' || device_id === '..') {
            return res.json({ success: false, error: 'Invalid device_id' });
        }

        const ts = timestamp || Date.now();
        await pool.query(
            'INSERT INTO mdm_command_results (cmd_id, device_id, success, result, timestamp) VALUES (?, ?, ?, ?, ?)',
            [cmd_id, device_id, ok ? 1 : 0, String(result || ''), ts]
        );

        // 保留最近2000条
        await pool.query(`
            DELETE FROM mdm_command_results
            WHERE id NOT IN (SELECT id FROM (SELECT id FROM mdm_command_results ORDER BY timestamp DESC LIMIT 2000) t)
        `);

        // 截图 base64 内嵌保存
        if (cmd_id.startsWith('ss_b64_') && ok && result) {
            try {
                const b64 = String(result).replace(/[^a-zA-Z0-9+/=]/g, '');
                if (b64.length > 1000 && b64.length <= 20 * 1024 * 1024) {
                    const buf = Buffer.from(b64, 'base64');
                    const ssDir = path.join(MDM_SS_DIR, device_id);
                    fs.mkdirSync(ssDir, { recursive: true });
                    const fp = path.join(ssDir, `screenshot_${Date.now()}.png`);
                    fs.writeFileSync(fp, buf);
                    const files = fs.readdirSync(ssDir).filter(f => f.endsWith('.png')).sort().reverse();
                    files.slice(20).forEach(f => { try { fs.unlinkSync(path.join(ssDir, f)); } catch {} });
                }
            } catch (e) {
                console.error('MDM screenshot save error:', e);
            }
        }
        res.json({ success: true });
    } catch (e) {
        console.error('MDM report result error:', e);
        res.json({ success: false });
    }
});

app.post('/api/mdm/screenshot/upload', requireUser, async (req, res) => {
    try {
        const { device_id, image } = req.body;
        if (!device_id || !image) return res.json({ success: false, error: 'Missing params' });
        // 校验 device_id，防止路径穿越
        if (!/^[\w.-]+$/.test(device_id) || device_id === '.' || device_id === '..') {
            return res.json({ success: false, error: 'Invalid device_id' });
        }

        let b64 = String(image);
        if (b64.includes(',')) b64 = b64.split(',', 2)[1];
        if (!/^[a-zA-Z0-9+/=\s]*$/.test(b64) || b64.length > 20 * 1024 * 1024) {
            return res.json({ success: false, error: 'Invalid image data' });
        }

        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 15 * 1024 * 1024) {
            return res.json({ success: false, error: 'Image too large' });
        }
        const ssDir = path.join(MDM_SS_DIR, device_id);
        fs.mkdirSync(ssDir, { recursive: true });
        const filename = `screenshot_${Date.now()}.png`;
        fs.writeFileSync(path.join(ssDir, filename), buf);

        const files = fs.readdirSync(ssDir).filter(f => f.endsWith('.png')).sort().reverse();
        files.slice(20).forEach(f => { try { fs.unlinkSync(path.join(ssDir, f)); } catch {} });

        res.json({ success: true, filename });
    } catch (e) {
        console.error('MDM screenshot upload error:', e);
        res.json({ success: false, error: e.message });
    }
});

// ─── MDM 管控台 API（需要 Web 登录） ────────────────────────────────────

// ─── Admin WS Token ───
app.get('/api/admin/ws-token', requireAdminSession, (req, res) => {
    const token = signToken({ type: 'admin', aid: req.session.adminId, username: req.session.adminUsername }, 3600000);
    res.json({ success: true, token });
});

// ─── 在线设备列表 ───
app.get('/api/mdm/devices/online', requireMdmLogin, (req, res) => {
    const online = [];
    for (const [id, client] of clients) {
        online.push({
            device_id: client._realDeviceId || id,
            username: client.username,
            connectedAt: client.connectedAt
        });
    }
    res.json({ success: true, data: online, count: online.length });
});

// 管理员 token 版在线设备列表（App 管理端使用 Bearer token 认证）
app.get('/api/admin/mdm/devices/online', requireAdmin, (req, res) => {
    const online = [];
    for (const [id, client] of clients) {
        online.push({
            device_id: client._realDeviceId || id,
            username: client.username,
            connectedAt: client.connectedAt
        });
    }
    res.json({ success: true, data: online, count: online.length });
});

// ─── 发送 MDM 指令 ───
app.post('/api/mdm/commands/send', requireAdminOrMdmLogin, async (req, res) => {
    try {
        const { type: cmdType, target = 'all', params = {} } = req.body;
        if (!cmdType) return res.json({ success: false, error: 'No command type' });

        const validationError = validateMdmCommand(cmdType, params);
        if (validationError) return res.json({ success: false, error: validationError });

        const shell = translateToShell(cmdType, params);
        const finalType = shell ? 'shell' : cmdType;
        const finalParams = shell ? { command: shell } : params;
        const cmdId = `cmd_${Date.now()}_${Math.floor(Math.random() * 100000)}`;

        // 手动弹窗/测试弹窗同步记入设备日志
        if (cmdType === 'show_test_popup' || cmdType === 'show_custom_popup' || cmdType === 'show_blocked_popup') {
            const popupTitle = cmdType === 'show_custom_popup'
                ? String(params.title || '自定义弹窗').substring(0, 200)
                : (cmdType === 'show_test_popup' ? '测试拦截弹窗' : '拦截弹窗');
            pool.query(
                'INSERT INTO mdm_event_logs (device_id, event_type, title, detail, level, created) VALUES (?, ?, ?, ?, ?, ?)',
                [target, 'manual_popup', popupTitle, JSON.stringify(params).substring(0, 2000), 'info', Date.now()]
            ).catch(() => {});
        }

        // 优先 WebSocket 下发
        let wsSent = false;
        if (target === 'all') {
            for (const [id, client] of clients) {
                if (client.ws.readyState === 1) {
                    client.ws.send(JSON.stringify({
                        id: cmdId, type: finalType, params: finalParams, timestamp: Date.now()
                    }));
                    wsSent = true;
                }
            }
        } else {
            const client = findDeviceClient(target);
            if (client && client.ws.readyState === 1) {
                client.ws.send(JSON.stringify({
                    id: cmdId, type: finalType, params: finalParams, timestamp: Date.now()
                }));
                wsSent = true;
            }
        }

        // WS 下发失败/设备不在线 → 写入 mdm_commands 表兜底
        if (!wsSent) {
            await pool.query(
                'INSERT INTO mdm_commands (id, type, target, params, created) VALUES (?, ?, ?, ?, ?)',
                [cmdId, finalType, target, JSON.stringify(finalParams), Date.now()]
            );
        }

        res.json({ success: true, cmd_id: cmdId, translated: !!shell, final_type: finalType, ws: wsSent });
    } catch (e) {
        console.error('MDM send command error:', e);
        res.json({ success: false, error: e.message });
    }
});

// 查询单条 MDM 命令的真实执行结果，供管理台展示诊断文本和失败原因。
app.get('/api/mdm/commands/result/:cmdId', requireAdminOrMdmLogin, async (req, res) => {
    try {
        const cmdId = String(req.params.cmdId || '');
        if (!/^cmd_[A-Za-z0-9_-]+$/.test(cmdId)) {
            return res.json({ success: false, error: 'Invalid command id' });
        }
        const [rows] = await pool.query(
            'SELECT cmd_id, device_id, success, result, timestamp FROM mdm_command_results WHERE cmd_id = ? ORDER BY timestamp DESC LIMIT 1',
            [cmdId]
        );
        res.json({ success: true, data: rows[0] || null });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

app.post('/api/mdm/devices/clear', requireMdmLogin, async (req, res) => {
    try {
        await pool.query('DELETE FROM mdm_devices');
        await pool.query('DELETE FROM mdm_user_info');
        await pool.query('DELETE FROM mdm_apps');
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false });
    }
});

app.post('/api/mdm/commands/clear', requireMdmLogin, async (req, res) => {
    try {
        await pool.query('DELETE FROM mdm_commands');
        await pool.query('DELETE FROM mdm_command_results');
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false });
    }
});

app.post('/api/mdm/events/clear', requireMdmLogin, async (req, res) => {
    try {
        await pool.query('DELETE FROM mdm_event_logs');
        await pool.query('DELETE FROM mdm_blocked_events');
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});

app.post('/api/mdm/device/:id/delete', requireMdmLogin, async (req, res) => {
    try {
        const ids = Array.isArray(req.body.device_ids) && req.body.device_ids.length
            ? req.body.device_ids.map(String)
            : [req.params.id];
        for (const did of ids) {
            if (!/^[\w.-]+$/.test(did) || did === '.' || did === '..') continue;
            await pool.query('DELETE FROM mdm_devices WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_user_info WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_apps WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_command_results WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_event_logs WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_blocked_events WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_local_logs WHERE device_id = ?', [did]);
            await pool.query('DELETE FROM mdm_commands WHERE target = ?', [did]);
            const ssDir = path.join(MDM_SS_DIR, did);
            if (fs.existsSync(ssDir)) fs.rmSync(ssDir, { recursive: true, force: true });
            const localLogDir = path.join(LOCAL_LOG_DIR, did);
            if (fs.existsSync(localLogDir)) fs.rmSync(localLogDir, { recursive: true, force: true });
        }
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});
};
