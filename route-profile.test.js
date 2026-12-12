/*
 * 路由响应 profile 回归测试
 *
 * 比 route-manifest.test.js 更强：不仅比对「路由是否存在/顺序」，
 * 还比对每条路由在 3 种身份下的**实际响应**（状态码、content-type、跳转目标、响应体指纹）。
 *
 * 这是拆分 server.js 时唯一能证明「搬移没有改变行为」的自动化手段 ——
 * 它在不需要 MySQL 的前提下，覆盖了路由匹配顺序、中间件链、鉴权闸门和 handler 出入口。
 *
 * 基线：tools/route-profile.baseline.json
 * 刷新：node tools/smoke-profile.js   （先读该脚本头部的说明，别无条件刷新）
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { buildProfile, statusDistribution, formatDistribution } = require('./tools/route-profile');

const BASELINE = path.join(__dirname, 'tools', 'route-profile.baseline.json');

test('全部路由在 3 种身份下的响应 profile 与基线一致', async (t) => {
    assert.ok(fs.existsSync(BASELINE), '缺少基线文件，请先运行: node tools/smoke-profile.js');
    const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    const actual = await buildProfile();

    t.diagnostic('实际状态码分布: ' + formatDistribution(statusDistribution(actual)));
    t.diagnostic('基线状态码分布: ' + formatDistribution(statusDistribution(baseline)));

    const bk = Object.keys(baseline.profile);
    const ak = Object.keys(actual.profile);

    const onlyBaseline = bk.filter((k) => !(k in actual.profile));
    const onlyActual = ak.filter((k) => !(k in baseline.profile));
    const changed = [];
    for (const k of bk) {
        if (!(k in actual.profile)) continue;
        const x = baseline.profile[k], y = actual.profile[k];
        if (x.status !== y.status || x.type !== y.type || x.loc !== y.loc || x.fp !== y.fp) {
            changed.push({ k, x, y });
        }
    }

    const lines = [];
    lines.push(`路由 ${baseline.routes} → ${actual.routes}，记录 ${bk.length} → ${ak.length}`);
    if (onlyBaseline.length) {
        lines.push(`\n基线有、现在没有（${onlyBaseline.length}）：`);
        for (const k of onlyBaseline.slice(0, 20)) lines.push('  - ' + k);
    }
    if (onlyActual.length) {
        lines.push(`\n现在有、基线没有（${onlyActual.length}）：`);
        for (const k of onlyActual.slice(0, 20)) lines.push('  + ' + k);
    }
    if (changed.length) {
        lines.push(`\n响应发生变化（${changed.length}）：`);
        const fmt = (o) => `status=${o.status} type=${o.type || '-'} loc=${o.loc || '-'} fp=${o.fp || '-'}`;
        for (const d of changed.slice(0, 25)) {
            lines.push('  ~ ' + d.k);
            lines.push('      基线: ' + fmt(d.x));
            lines.push('      现在: ' + fmt(d.y));
        }
        if (changed.length > 25) lines.push(`  … 另有 ${changed.length - 25} 条未列出`);
    }
    if (!lines.length || (onlyBaseline.length + onlyActual.length + changed.length) > 0) {
        lines.push('\n如果这是有意的改动，运行 `node tools/smoke-profile.js` 刷新基线并在提交信息中说明原因。');
    }

    const diffCount = onlyBaseline.length + onlyActual.length + changed.length;
    assert.strictEqual(diffCount, 0, lines.join('\n'));
});
