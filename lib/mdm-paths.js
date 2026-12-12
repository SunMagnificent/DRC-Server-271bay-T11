/*
 * MDM 存储目录。
 *
 * ⚠️ 路径修正说明：
 * 这两个常量原先声明在 server.js 里，用 path.join(__dirname, 'data', ...) 解析。
 * 抽出到 lib/ 之后 __dirname 变成 DRCServer/lib，直接照搬会指向
 * DRCServer/lib/data/... —— 目录会照常创建、程序也不报错，属于**静默的行为偏移**，
 * route-profile.test.js 也抓不到（它只比对 HTTP 响应）。
 *
 * 因此这里显式加一级 '..' 回到 DRCServer 根，使最终目录与抽取前完全一致：
 *   DRCServer/data/screenshots
 *   DRCServer/data/local_logs
 */
const path = require('path');
const fs = require('fs');

// DRCServer 根目录（本文件在 DRCServer/lib/ 下）
const SERVER_ROOT = path.join(__dirname, '..');

const MDM_SS_DIR = path.join(SERVER_ROOT, 'data', 'screenshots');
fs.mkdirSync(MDM_SS_DIR, { recursive: true });

const LOCAL_LOG_DIR = path.join(SERVER_ROOT, 'data', 'local_logs');
fs.mkdirSync(LOCAL_LOG_DIR, { recursive: true });

module.exports = { SERVER_ROOT, MDM_SS_DIR, LOCAL_LOG_DIR };
