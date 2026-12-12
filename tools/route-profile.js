/*
 * 路由响应 profile 生成器
 *
 * 用途：验证「纯代码搬移/重构」没有改变服务端行为。
 *
 * 原理
 *   1. 只把 mysql2/promise 的 createPool 换成假 pool：db.js 的真实逻辑（hashPassword、
 *      conversationId、群成员判定…）照常运行，只有 SQL 返回是罐头数据。因此测到的是
 *      真实 handler 代码路径，而不是被 mock 掉的空壳。
 *   2. 不调用 startServer()，所以不连数据库、不占用 5330 端口（用 0 端口随机分配）。
 *   3. 对全部路由各发 3 种身份的请求（匿名 / 普通用户 token / 管理员 token），
 *      记录 状态码 + content-type + 跳转目标 + 响应体规范化指纹。
 *   4. 与 tools/route-profile.baseline.json 逐条比对（见 route-profile.test.js），
 *      或在重构前后各生成一份做 diff。
 *
 * 覆盖范围：路由匹配与注册顺序、中间件链、鉴权闸门、handler 入口到出口。
 * 不覆盖：真实 SQL 语义与真实数据下的分支 —— 那需要能连的 MySQL。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const DEFAULT_SERVER_DIR = path.resolve(__dirname, '..');

// ---------- 假 pool：按 SQL 特征返回罐头结果 ----------
function rowsFor(sql) {
    const s = String(sql).replace(/\s+/g, ' ').trim();
    if (/^INSERT/i.test(s)) return { insertId: 1, affectedRows: 1 };
    if (/^UPDATE playground_invites\b/i.test(s)) return { affectedRows: 0 };
    if (/^(UPDATE|DELETE)/i.test(s)) return { affectedRows: 1 };
    if (/COUNT\(\*\)/i.test(s)) return [{ c: 0 }];
    if (/FROM ADMINS/i.test(s)) return [{ id: 1, username: 'stubadmin', is_active: 1 }];
    if (/IS_ACTIVE/i.test(s)) return [{ is_active: 1 }];
    if (/FROM ACTIVATION_KEYS/i.test(s)) return [];
    if (/FROM USERS/i.test(s)) return [{ username: 'stubuser', is_active: 1 }];
    if (/FROM `?GROUPS`?/i.test(s)) return [{ id: 1, name: 'stub', owner: 'stubuser', member_limit: 200 }];
    if (/FROM GROUP_MEMBERS/i.test(s)) return [{ group_id: 1, username: 'stubuser', role: 'member' }];
    if (/FROM PERMISSIONS/i.test(s)) return [{ permission: 'stub', granted: 1 }];
    return [];
}
function makeFakePool() {
    const q = async (sql) => [rowsFor(sql), []];
    const conn = () => ({
        query: q, execute: q, release() {},
        beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}
    });
    return { query: q, execute: q, end: async () => {}, getConnection: async () => conn(), on: () => {} };
}

// ---------- 路由枚举（与 route-manifest.test.js 同一套逻辑）----------
function joinPath(prefix, p) {
    const a = String(prefix || '').replace(/\/+$/, '');
    const b = String(p || '');
    if (!a) return b.startsWith('/') ? b : '/' + b;
    if (b === '/') return a;
    return a + (b.startsWith('/') ? b : '/' + b);
}
function mountPathOf(layer) {
    try {
        const s = layer.regexp && layer.regexp.source;
        if (!s) return '';
        const m = s.match(/^\^\\\/(.*?)\\\/\?\(\?=/);
        return m ? '/' + m[1].replace(/\\\//g, '/') : '';
    } catch (_) { return ''; }
}
function collectRoutes(app) {
    const routes = [];
    (function walk(stack, prefix) {
        for (const layer of stack || []) {
            if (layer.route) {
                const full = joinPath(prefix, layer.route.path);
                for (const m of Object.keys(layer.route.methods || {})) {
                    if (layer.route.methods[m]) routes.push({ method: m.toUpperCase(), path: full });
                }
            } else if (layer.handle && Array.isArray(layer.handle.stack)) {
                walk(layer.handle.stack, joinPath(prefix, mountPathOf(layer)));
            }
        }
    })(app._router && app._router.stack, '');
    routes.sort((a, b) => (a.method + a.path).localeCompare(b.method + b.path));
    return routes;
}

// ---------- token 铸造：与 lib/auth.js 算法一致 ----------
require('./test-env');
function b64url(buf) {
    return Buffer.from(buf).toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function signToken(payload, secret = process.env.DRC_TOKEN_SECRET) {
    const body = b64url(JSON.stringify({ ...payload, iat: 1700000000000, exp: 4102444800000 }));
    return body + '.' + b64url(crypto.createHmac('sha256', secret).update(body).digest());
}
const IDENTITIES = [
    { name: 'anon', token: null },
    { name: 'user', token: signToken({ type: 'user', uid: 1, username: 'stubuser' }) },
    { name: 'admin', token: signToken({ type: 'admin', aid: 1, username: 'stubadmin' }) }
];

// ---------- 响应规范化（抹掉非确定内容）----------
function normalize(raw) {
    let s = String(raw);
    // 游乐场授权票据是一次性随机值；保留响应结构，抹掉其值避免 profile 每次漂移。
    s = s.replace(/("ticket"\s*:\s*")[^"]*(")/gi, '$1TICKET$2');
    s = s.replace(/[0-9a-fA-F]{16,}/g, 'HEX');
    s = s.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, 'TS');
    s = s.replace(/\d{10,}/g, 'NUM');
    s = s.replace(/\s+/g, ' ');
    if (s.length > 400) s = s.slice(0, 400);
    return s;
}
function concretePath(p) {
    return p.replace(/:([A-Za-z_][\w]*)/g, (_, name) => {
        if (/file|filename/.test(name)) return 'x.txt';
        if (/username/.test(name)) return 'stubuser';
        if (/permission/.test(name)) return 'stub';
        return '1';
    });
}

function doRequest(port, route, ident, timeoutMs) {
    return new Promise((resolve) => {
        const headers = {};
        if (ident.token) headers['x-drc-token'] = ident.token;
        let body = null;
        if (route.method !== 'GET' && route.method !== 'DELETE') {
            body = Buffer.from('{}');
            headers['content-type'] = 'application/json';
            headers['content-length'] = body.length;
        }
        const req = http.request(
            { host: '127.0.0.1', port, method: route.method, path: concretePath(route.path), headers },
            (res) => {
                let data = '';
                res.on('data', (c) => { if (data.length < 20000) data += c; });
                res.on('end', () => resolve({
                    status: res.statusCode,
                    type: String(res.headers['content-type'] || '').split(';')[0],
                    loc: res.headers.location || null,
                    fp: crypto.createHash('sha256').update(normalize(data)).digest('hex').slice(0, 12)
                }));
            }
        );
        req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ status: 'TIMEOUT', type: '', loc: null, fp: '' }); });
        req.on('error', (e) => resolve({ status: 'ERR:' + e.code, type: '', loc: null, fp: '' }));
        if (body) req.write(body);
        req.end();
    });
}

/**
 * 生成路由响应 profile。
 * @param {{serverDir?: string, timeoutMs?: number, concurrency?: number}} [opts]
 * @returns {Promise<{routes:number, entries:number, identities:string[], profile:object}>}
 */
async function buildProfile(opts = {}) {
    const serverDir = opts.serverDir || DEFAULT_SERVER_DIR;
    const timeoutMs = opts.timeoutMs || 3000;
    const concurrency = opts.concurrency || 8;

    // 必须在 require server.js 之前把 mysql2/promise 塞进模块缓存
    const mysqlPath = require.resolve('mysql2/promise', { paths: [serverDir] });
    if (!require.cache[mysqlPath]) {
        require.cache[mysqlPath] = {
            id: mysqlPath, filename: mysqlPath, loaded: true, children: [], paths: [],
            exports: { createPool: () => makeFakePool() }
        };
    }

    const { app } = require(path.join(serverDir, 'server.js'));
    const routes = collectRoutes(app);

    const srv = http.createServer(app);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;

    const jobs = [];
    for (const ident of IDENTITIES) for (const route of routes) jobs.push({ ident, route });

    const profile = {};
    let cursor = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (cursor < jobs.length) {
            const { ident, route } = jobs[cursor++];
            const key = route.method + ' ' + route.path + ' [' + ident.name + ']';
            try {
                profile[key] = await doRequest(port, route, ident, timeoutMs);
            } catch (e) {
                profile[key] = { status: 'THROW:' + e.message, type: '', loc: null, fp: '' };
            }
        }
    }));

    srv.close();

    const sorted = {};
    for (const k of Object.keys(profile).sort()) sorted[k] = profile[k];
    return {
        routes: routes.length,
        entries: Object.keys(sorted).length,
        identities: IDENTITIES.map((i) => i.name),
        profile: sorted
    };
}

function statusDistribution(prof) {
    const counts = {};
    for (const k of Object.keys(prof.profile)) {
        const s = String(prof.profile[k].status);
        counts[s] = (counts[s] || 0) + 1;
    }
    return counts;
}

function formatDistribution(counts) {
    return Object.keys(counts).sort((a, b) => Number(a) - Number(b))
        .map((k) => k + '×' + counts[k]).join('  ');
}

module.exports = { buildProfile, statusDistribution, formatDistribution, collectRoutes, DEFAULT_SERVER_DIR };
