#!/usr/bin/env node
/*
 * 生成（或刷新）路由响应 profile 基线。
 *
 *   node tools/smoke-profile.js                     # 写入 tools/route-profile.baseline.json
 *   node tools/smoke-profile.js <输出文件>            # 写到别处（用于重构前后 diff）
 *
 * 重构后想让 route-profile.test.js 重新通过，只有两种情况可以刷新基线：
 *   1. 确认响应变化是本次改动有意为之（例如确实改了某个接口的返回）
 *   2. 确实新增/删除了路由（此时 route-manifest.baseline.json 也要一起更新）
 * 不要因为「测试挂了」就无脑刷新基线 —— 那等于把回归保障删掉。
 */
const fs = require('fs');
const path = require('path');
const { buildProfile, statusDistribution, formatDistribution } = require('./route-profile');

const out = path.resolve(process.argv[2] || path.join(__dirname, 'route-profile.baseline.json'));

(async () => {
    const prof = await buildProfile();
    fs.writeFileSync(out, JSON.stringify(prof, null, 1));
    console.log('路由 ' + prof.routes + ' 条 × 身份 ' + prof.identities.length + ' 种 = ' + prof.entries + ' 条记录');
    console.log('状态码分布: ' + formatDistribution(statusDistribution(prof)));
    console.log('已写入: ' + out);
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
