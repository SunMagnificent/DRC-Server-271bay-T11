/*
 * 应用内品牌资源（登录页 Logo / 应用显示名）的存储。
 *
 * 设计目标（对应「服务器带宽很小」的诉求）：
 *   - 客户端只需要一次很小的 JSON 请求就能判断"有没有更新"；
 *   - 只有 version 变化时才下载图片，未变化时用本地缓存，不再走网络；
 *   - version 直接取图片内容的 sha256 前缀，天然幂等（重复上传同一张图不会触发重下）。
 *
 * 目录：DRCServer/data/branding/
 *   logo.<ext>   当前 Logo 图片
 *   meta.json    { version, mime, ext, name, updatedAt }
 *
 * ⚠️ 本文件在 DRCServer/lib/ 下，__dirname 指向 lib/，所以路径必须显式加一级 '..'
 *    回到 DRCServer 根（同 lib/mdm-paths.js、lib/chat-media.js 的处理方式）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SERVER_ROOT = path.join(__dirname, '..');
const BRANDING_DIR = path.join(SERVER_ROOT, 'data', 'branding');
const META_FILE = path.join(BRANDING_DIR, 'meta.json');

const BRANDING_MAX_BYTES = 2 * 1024 * 1024;
const BRANDING_TYPES = new Map([
    ['image/png', 'png'],
    ['image/jpeg', 'jpg'],
    ['image/jpg', 'jpg'],
    ['image/webp', 'webp']
]);

fs.mkdirSync(BRANDING_DIR, { recursive: true });

function extensionForMime(mime) {
    return BRANDING_TYPES.get(String(mime || '').split(';')[0].trim().toLowerCase()) || null;
}

function readMeta() {
    try {
        const parsed = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.version) return parsed;
        return null;
    } catch (_) {
        return null;
    }
}

function writeMeta(meta) {
    fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

function logoPathFor(meta) {
    if (!meta || !meta.ext) return null;
    return path.join(BRANDING_DIR, `logo.${meta.ext}`);
}

/** 当前品牌配置；没有自定义 Logo 时回退到包内默认图标（version 为空）。 */
function currentBranding() {
    const meta = readMeta();
    const file = logoPathFor(meta);
    const exists = !!(meta && file && fs.existsSync(file) && fs.statSync(file).size > 0);
    return {
        version: exists ? String(meta.version) : '',
        name: (meta && meta.name) || '',
        mime: exists ? meta.mime || 'image/png' : '',
        updatedAt: (meta && meta.updatedAt) || 0,
        file: exists ? file : null
    };
}

/**
 * 保存新的 Logo（原子写），version = 内容 sha256 前 16 位。
 * @returns {{version:string, mime:string, ext:string, name:string}}
 */
function saveBranding(buffer, mime, name) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error('图片内容为空');
    }
    if (buffer.length > BRANDING_MAX_BYTES) {
        throw new Error('图片不能超过 2MB');
    }
    const ext = extensionForMime(mime) || sniffExtension(buffer);
    if (!ext) {
        throw new Error('只支持 PNG / JPG / WEBP 图片');
    }
    const version = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const safeName = String(name || '').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '').trim().slice(0, 60);
    const next = { version, mime: mime || `image/${ext === 'jpg' ? 'jpeg' : ext}`, ext, name: safeName, updatedAt: Date.now() };

    const target = path.join(BRANDING_DIR, `logo.${ext}`);
    const temp = path.join(BRANDING_DIR, `.logo.${ext}.tmp`);
    fs.writeFileSync(temp, buffer);
    fs.renameSync(temp, target);

    // 换了扩展名时清理旧文件，避免 data/branding 里堆积
    const previous = readMeta();
    const previousFile = logoPathFor(previous);
    if (previousFile && previousFile !== target && fs.existsSync(previousFile)) {
        try { fs.rmSync(previousFile, { force: true }); } catch (_) {}
    }
    writeMeta(next);
    return next;
}

/** 删除自定义 Logo，客户端下次刷新会回退到包内默认图标。 */
function clearBranding() {
    const meta = readMeta();
    const file = logoPathFor(meta);
    if (file && fs.existsSync(file)) {
        try { fs.rmSync(file, { force: true }); } catch (_) {}
    }
    try { fs.rmSync(META_FILE, { force: true }); } catch (_) {}
    return true;
}

/** Content-Type 缺失/错误时按魔数兜底识别。 */
function sniffExtension(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpg';
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
    return null;
}

module.exports = {
    BRANDING_DIR,
    BRANDING_MAX_BYTES,
    clearBranding,
    currentBranding,
    extensionForMime,
    saveBranding
};
