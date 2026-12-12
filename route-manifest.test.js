require('./tools/test-env');
/*
 * 路由注册回归测试
 *
 * 目的：server.js 是一个 3000+ 行的单体文件，重构（拆分模块）时最容易出的事故是
 * 「路由路径变了」，而这两者都不会被单元测试发现，也不会在
 * node --check 里报错。这个测试把 API 与页面路由清单冻结成基线，逐条比对。
 *
 * 它不需要 MySQL：server.js 被 require 时只构建 app，不调用 startServer()，
 * 因此不连数据库、不监听端口。
 *
 * 如果这个测试失败，说明路由被改动/丢失/重排了。有两种正确处理方式：
 *   1. 是意外改动 → 修复代码，不要动基线。
 *   2. 是有意的接口变更 → 确认后更新 route-manifest.baseline.json，
 *      并在同一个提交里说明原因（新增/删除/改路径）。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const BASELINE = path.join(__dirname, 'route-manifest.baseline.json');

function joinPath(prefix, p) {
    const a = String(prefix || '').replace(/\/+$/, '');
    const b = String(p || '');
    if (!a) return b.startsWith('/') ? b : '/' + b;
    if (b === '/') return a;
    return a + (b.startsWith('/') ? b : '/' + b);
}

// 从 Express 4 的 layer.regexp 里还原 app.use('/prefix', router) 的挂载前缀
function mountPathOf(layer) {
    try {
        const s = layer.regexp && layer.regexp.source;
        if (!s) return '';
        const m = s.match(/^\^\\\/(.*?)\\\/\?\(\?=/);
        if (!m) return '';
        return '/' + m[1].replace(/\\\//g, '/');
    } catch (_) {
        return '';
    }
}

function collectRoutes(app) {
    const out = [];
    (function walk(stack, prefix) {
        for (const layer of stack || []) {
            if (layer.route) {
                const full = joinPath(prefix, layer.route.path);
                for (const m of Object.keys(layer.route.methods || {})) {
                    if (layer.route.methods[m]) out.push(m.toUpperCase() + ' ' + full);
                }
            } else if (layer.handle && Array.isArray(layer.handle.stack)) {
                walk(layer.handle.stack, joinPath(prefix, mountPathOf(layer)));
            }
        }
    })(app._router && app._router.stack, '');
    return out.sort();
}

test('server.js 注册的路由与基线清单完全一致', async (t) => {
    const { app } = require('./server.js');
    assert.ok(app && app._router, 'server.js 应当导出 Express app');

    const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    const actual = collectRoutes(app);

    const missing = baseline.filter((r) => !actual.includes(r));
    const added = actual.filter((r) => !baseline.includes(r));

    const detail = [
        `基线 ${baseline.length} 条，实际 ${actual.length} 条`,
        missing.length ? `\n丢失的路由（${missing.length}）：\n  ` + missing.join('\n  ') : '',
        added.length ? `\n新增的路由（${added.length}）：\n  ` + added.join('\n  ') : ''
    ].join('');

    assert.deepStrictEqual(actual, baseline, detail);

    t.diagnostic(`路由数量 ${actual.length}，与基线一致`);

    // mysql2 连接池会保持事件循环，显式关闭以便 node --test 正常退出
    const { pool } = require('./db');
    if (pool && typeof pool.end === 'function') {
        await pool.end().catch(() => {});
    }
});
