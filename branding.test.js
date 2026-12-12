require('./tools/test-env');
/*
 * /api/branding/logo 的回归测试。
 *
 * 这条测试锁的是一个真实踩过的坑：客户端请求图标时，If-None-Match 送的是它刚拿到手的
 * **服务端当前版本号**（而不是它本地持有的版本），如果服务端照 HTTP 语义回 304，
 * 客户端就会把 304 理解成"没有新图片"，于是后台上传的新图标永远显示不出来。
 * 所以这个接口必须**无条件返回字节**。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

// 用替身顶掉品牌存储：跑测试不碰 DRCServer/data/branding，
// 免得在生产机上执行 npm test 时把后台真实上传的 Logo 覆盖掉。
const brandingStore = require('./lib/branding');
let fakeLogo = { version: '', name: '', mime: '', updatedAt: 0, file: null };
brandingStore.currentBranding = () => fakeLogo;

// 必须在 lib/branding 被替换之后再 require 路由（路由在加载时解构 currentBranding）
const { registerBrandingApi } = require('./routes/branding');

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64'
);
const VERSION = 'a4bcd7b80c65e14e';

/** 起一个只挂了品牌公开接口的临时服务器，用完即关。 */
async function withServer(run) {
    const app = express();
    registerBrandingApi(app);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        await run(`http://127.0.0.1:${server.address().port}`);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
}

async function getLogo(base, headers) {
    const res = await fetch(`${base}/api/branding/logo?v=${VERSION}`, { headers });
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, body, type: res.headers.get('content-type') || '' };
}

test('图标接口无条件返回图片字节（即使客户端声称已持有当前版本）', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'drc-branding-')), 'logo.png');
    fs.writeFileSync(file, PNG);
    fakeLogo = { version: VERSION, name: 'DRC Manager', mime: 'image/png', updatedAt: Date.now(), file };
    try {
        await withServer(async (base) => {
            const plain = await getLogo(base, {});
            assert.equal(plain.status, 200);
            assert.deepEqual(plain.body, PNG);
            assert.match(plain.type, /^image\/png/);

            // 旧客户端就是这样发的：If-None-Match 里放的是服务端当前版本
            const claimed = await getLogo(base, { 'If-None-Match': `"${VERSION}"` });
            assert.equal(claimed.status, 200, '不能用 304 回绝自称已是最新的客户端');
            assert.deepEqual(claimed.body, PNG);

            const weak = await getLogo(base, { 'If-None-Match': `W/"${VERSION}"` });
            assert.equal(weak.status, 200);
            assert.deepEqual(weak.body, PNG);

            const stale = await getLogo(base, { 'If-None-Match': '"0000000000000000"' });
            assert.equal(stale.status, 200);
            assert.deepEqual(stale.body, PNG);
        });
    } finally {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
});

test('未配置自定义图标时返回 404', async () => {
    fakeLogo = { version: '', name: '', mime: '', updatedAt: 0, file: null };
    await withServer(async (base) => {
        const res = await getLogo(base, {});
        assert.equal(res.status, 404);
        assert.match(res.body.toString('utf8'), /"success":false/);
    });
});

test('/api/branding 元数据只回版本号与显示名，不回图片', async () => {
    fakeLogo = { version: VERSION, name: 'DRC Manager', mime: 'image/png', updatedAt: 1, file: null };
    await withServer(async (base) => {
        const res = await fetch(`${base}/api/branding`);
        const json = await res.json();
        assert.equal(res.status, 200);
        assert.equal(json.success, true);
        assert.equal(json.data.version, VERSION);
        assert.equal(json.data.name, 'DRC Manager');
        assert.equal(json.data.url, `/api/branding/logo?v=${VERSION}`);
    });
});
