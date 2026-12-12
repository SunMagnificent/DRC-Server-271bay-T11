const express = require('express');
const path = require('path');
const fs = require('fs');
const { requireEnv } = require('./lib/config');

const {
    pool,
    initDatabase,
    ensureDefaultAdmin,
    ensureChatTable,
    ensureMdmDeviceColumns,
    ensureMdmEventTable,
    ensureDefaultGroup,
    ensureAdminsInAllGroups,
    migrateConversationIds,
    ensurePlaygroundTable,
    ensurePlaygroundMatchesTable
} = require('./db');

// WebSocket 服务实例（连接池状态与查找辅助在 lib/ws-registry.js 里维护）
const { adminWss, wss } = require('./lib/ws-registry');
const { spearWss, registerSpearWs } = require('./ws/spear-duel');
const { playgroundWss, registerPlaygroundWs } = require('./ws/playground');

// ⚠️ 拆分/新增模块时注意：新模块的 require 必须放在**本文件顶部、任何路由注册之前**。
// const 解构不像函数声明那样提升，放到文件后部会让先注册的路由撞上暂时性死区
// （历史上 /api/chat/image 用到 requireUser 时踩过这个坑，见 AGENTS.md §4）。

const registerAdminChat = require('./routes/admin-chat');
const registerAdminPages = require('./routes/admin-pages');
const registerAdminPlayground = require('./routes/admin-playground');
const registerAdminMdmPages = require('./routes/admin-mdm-pages');
const registerMdmApi = require('./routes/mdm-api');
const { CHAT_AUDIO_DIR, CHAT_IMAGE_DIR } = require('./lib/chat-media');
const registerChatMedia = require('./routes/chat-media');
const registerPublicApi = require('./routes/public');
const registerAdminApi = require('./routes/admin-api');
const registerUserApi = require('./routes/user');
const registerChatApi = require('./routes/chat');
const registerFriendsApi = require('./routes/friends');
const registerPrivateChatApi = require('./routes/private-chat');
const registerGroupsApi = require('./routes/groups');
const registerPlaygroundApi = require('./routes/playground');
const registerDoudizhuApi = require('./routes/doudizhu');
const doudizhuWss = require('./ws/doudizhu');
const registerPlaygroundAdminEntry = require('./routes/playground-admin');
const registerBilliardsApi = require('./routes/billiards');
const billiardsWss = require('./ws/billiards');
const ddzWallet = require('./lib/ddz-wallet');
const { registerBrandingApi, registerBrandingAdmin } = require('./routes/branding');
const registerDeviceWs = require('./ws/device');
const registerAdminWs = require('./ws/admin');
const app = express();
const PORT = Number(process.env.PORT || 5330);
const HOST = process.env.HOST || '127.0.0.1';

// 中间件
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// 聊天图片/音频的上传与读取（4 个路由）；目录与图片校验常量在 lib/chat-media.js
registerChatMedia(app);

setInterval(async () => {
    try {
        // 过期（7 天）或已撤回的消息都要清掉磁盘文件；deleted_at 非空 = 已撤回
        const staleImage = 'image_file IS NOT NULL AND (deleted_at IS NOT NULL OR (image_expires_at IS NOT NULL AND image_expires_at < NOW()))';
        const staleAudio = 'audio_file IS NOT NULL AND (deleted_at IS NOT NULL OR (audio_expires_at IS NOT NULL AND audio_expires_at < NOW()))';
        const [rows] = await pool.query(`SELECT image_file, NULL AS audio_file FROM chat_messages WHERE ${staleImage} UNION SELECT image_file, NULL AS audio_file FROM private_messages WHERE ${staleImage} UNION SELECT NULL AS image_file, audio_file FROM chat_messages WHERE ${staleAudio} UNION SELECT NULL AS image_file, audio_file FROM private_messages WHERE ${staleAudio}`);
        for (const row of rows) { if (row.image_file) fs.rmSync(path.join(CHAT_IMAGE_DIR, path.basename(row.image_file)), { force: true }); if (row.audio_file) fs.rmSync(path.join(CHAT_AUDIO_DIR, path.basename(row.audio_file)), { force: true }); }
        await pool.query(`UPDATE chat_messages SET image_file=NULL WHERE ${staleImage}`);
        await pool.query(`UPDATE private_messages SET image_file=NULL WHERE ${staleImage}`);
        await pool.query(`UPDATE chat_messages SET audio_file=NULL WHERE ${staleAudio}`);
        await pool.query(`UPDATE private_messages SET audio_file=NULL WHERE ${staleAudio}`);
    } catch (_) {}
}, 60 * 60 * 1000).unref();

// ============ Token 鉴权（简易 HMAC-SHA256 签名） ============
// 实现已抽取到 lib/auth.js（字节级剪切，未改写逻辑）。
// 引入语句在文件顶部——必须先于本行之前的任何路由注册执行。

// ============ API 路由 ============

// 1. 用户登录
registerPublicApi(app);

// ============ 管理员 API ============

// 管理员登录
registerAdminApi(app);

// ============ 新增：用户接口 ============

// 用户修改密码
registerUserApi(app);

// ============ 聊天 API ============

// 发送消息
registerChatApi(app);

// ============ 好友 API ============

registerFriendsApi(app);

// ============ 私聊 API ============

registerPrivateChatApi(app);

// ============ 多群管理 API ============

// 我加入的群列表
registerGroupsApi(app);

// ============ 游乐场 API ============

registerPlaygroundApi(app);
registerDoudizhuApi(app);
registerBilliardsApi(app);
registerPlaygroundAdminEntry(app);

// ============ 应用内品牌资源 API ============

// 登录页 Logo / 应用显示名（公开：登录页未登录时就要拉取；客户端按 version 缓存）
registerBrandingApi(app);

// ============ MDM 远程管控平台集成 ============

const session = require('express-session');
const FileStore = require('session-file-store')(session);

// EJS 模板引擎
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// 反向代理支持（Baota/Nginx 转发的场景）
app.set('trust proxy', 1);

// Session：用文件存储，支持 PM2 多进程 + 服务重启后不丢登录
const SESSION_DIR = path.join(__dirname, 'data', 'sessions');
fs.mkdirSync(SESSION_DIR, { recursive: true });
app.use(session({
    store: new FileStore({
        path: SESSION_DIR,
        ttl: 86400,
        retries: 1,
        reapInterval: 3600
    }),
    secret: requireEnv('SESSION_SECRET'),
    resave: false,
    saveUninitialized: false,
    cookie: {
        maxAge: 86400 * 1000,
        httpOnly: true,
        sameSite: 'lax'
    }
}));

// MDM 截图 / 本地日志存储目录（实现见 lib/mdm-paths.js，那里修正了 __dirname）


// 实现见 lib/mdm-helpers.js（字节级剪切）

// ============ 管理员聊天 ============

registerAdminChat(app);

// ─── 插件目录管理页（App 插件页展示的应用信息） ────────────────────────


// ─── 品牌图标管理页（登录页 Logo；依赖 session，必须放在这里） ──────────

registerBrandingAdmin(app);

// MDM Shell 命令翻译（从领创命令类型转为 adb shell 命令）
// 实现见 lib/mdm-commands.js（字节级剪切）

// ─── 公开页 ─────────────────────────────────────────────────────────────

registerAdminPages(app);
registerAdminPlayground(app);

// ─── MDM 管控台 Web UI（挂在 /admin/mdm/ 下） ──────────────────────────

registerAdminMdmPages(app);

// ─── MDM 设备 API（无需登录，Android 客户端调用） ───────────────────────

registerMdmApi(app);

// 静态资源（放在路由之后，避免劫持 EJS 模板）
app.use(express.static(path.join(__dirname, 'public')));

// ============ WebSocket 连接处理 ============

registerDeviceWs();

// ============ 管理端 WebSocket（屏幕查看等） ============

registerAdminWs();
registerPlaygroundWs();
registerSpearWs();

// ============ 启动服务器 ============

async function startServer() {
    requireEnv('DB_USER');
    requireEnv('DB_PASSWORD');
    requireEnv('DB_NAME');
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error('PORT 必须为 1 至 65535 之间的整数');
    }
    await initDatabase();
    await ensureDefaultAdmin();
    await ensureChatTable();
    await ensureMdmDeviceColumns();
    await ensureMdmEventTable();
    await migrateConversationIds();
    await ensurePlaygroundTable();
    await ensurePlaygroundMatchesTable();
    await ddzWallet.schema().catch(error => console.error("斗地主 QB 表初始化失败:", error.message));

    // 初始化默认群，并把历史 chat_messages 归入默认群
    const gid = await ensureDefaultGroup();
    if (gid) {
        try {
            await pool.query('UPDATE chat_messages SET group_id = ? WHERE group_id IS NULL', [gid]);
            // 存量用户补入默认群，避免"默认群 0 人"
            await pool.query(
                "INSERT IGNORE INTO group_members (group_id, username, role) SELECT ?, username, 'member' FROM users",
                [gid]
            );
        } catch (e) {
            console.error('⚠️ 历史消息归入默认群失败:', e.message);
        }
    }
    // 平台管理员加入全部群（含新建群），可在群里被设置/自设彩色标签
    await ensureAdminsInAllGroups();

    const http = require('http');
    const server = http.createServer(app);
    server.on('upgrade', (request, socket, head) => {
        if (request.url.startsWith('/ws/admin')) {
            adminWss.handleUpgrade(request, socket, head, (ws) => {
                adminWss.emit('connection', ws, request);
            });
        } else if (request.url.split('?')[0] === '/ws/playground/spear-duel') {
            spearWss.handleUpgrade(request, socket, head, (ws) => spearWss.emit('connection', ws, request));
        } else if (request.url.split('?')[0] === '/ws/playground/doudizhu') {
            doudizhuWss.handleUpgrade(request, socket, head, (ws) => doudizhuWss.emit('connection', ws, request));
        } else if (request.url.split('?')[0] === '/ws/playground/billiards') {
            billiardsWss.handleUpgrade(request, socket, head, (ws) => billiardsWss.emit('connection', ws, request));
        } else if (request.url.startsWith('/ws/playground')) {
            playgroundWss.handleUpgrade(request, socket, head, (ws) => {
                playgroundWss.emit('connection', ws, request);
            });
        } else if (request.url.startsWith('/ws')) {
            wss.handleUpgrade(request, socket, head, (ws) => {
                wss.emit('connection', ws, request);
            });
        } else {
            socket.destroy();
        }
    });

    server.listen(PORT, HOST, () => {
        console.log(`DRC Manager 服务器运行在端口 ${PORT}`);
        console.log(`API地址: http://localhost:${PORT}/api`);
        console.log(`管理后台: http://localhost:${PORT}/admin`);
    });
}

module.exports = { app, startServer };

// 仅在被直接执行时启动。被 require 时只构建 app（不连数据库、不监听端口），
// 这样测试与重构对账可以安全地检查路由注册结果。详见 route-manifest.test.js。
if (require.main === module) {
    startServer().catch(async (error) => {
        console.error(error.message);
        process.exitCode = 1;
        await pool.end();
    });
}
