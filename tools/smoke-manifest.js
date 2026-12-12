#!/usr/bin/env node
/*
 * 生成（或刷新）路由清单基线 route-manifest.baseline.json。
 *
 *   node tools/smoke-manifest.js                 # 写入 route-manifest.baseline.json
 *   node tools/smoke-manifest.js <输出文件>        # 写到别处（用于重构前后 diff）
 *
 * 路由枚举复用 tools/route-profile.js 导出的 collectRoutes（返回 {method, path}），
 * 再拼成 route-manifest.test.js 使用的 "METHOD /path" 字符串并按默认排序，
 * 保证与测试的比对结果一致。
 *
 * 什么时候可以刷新：确实有意新增/删除/改动了路由路径。
 * 不要因为「测试挂了」就无脑刷新 —— 那等于把回归保障删掉。
 * 新增路由时 route-manifest 与 route-profile 两份基线要一起刷新。
 */
const fs = require('fs');
const path = require('path');
const { collectRoutes } = require('./route-profile');

const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'route-manifest.baseline.json'));

const { app } = require('../server.js');
const routes = collectRoutes(app).map((r) => `${r.method} ${r.path}`).sort();
fs.writeFileSync(out, JSON.stringify(routes, null, 2) + '\n');
console.log(`路由 ${routes.length} 条`);
console.log('已写入: ' + out);

const { pool } = require('../db');
if (pool && typeof pool.end === 'function') {
    pool.end().catch(() => {}).finally(() => process.exit(0));
} else {
    process.exit(0);
}
