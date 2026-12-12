// 数据层：数据库连接池、建表/迁移、以及聊天/群/权限相关的数据辅助函数。
// 从 server.js 拆出，统一所有 SQL 初始化与常用查询，避免"双 schema 源"漂移。
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const { requireEnv } = require('./lib/config');

// 数据库连接配置
const dbConfig = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
};

let pool;
try {
    pool = mysql.createPool(dbConfig);
} catch (error) {
    console.error('❌ 数据库连接失败:', error.message);
    process.exit(1);
}

// 初始化数据库：实际连接测试（失败立即退出）+ 幂等迁移
async function initDatabase() {
    try {
        await pool.query('SELECT 1');
        try { await pool.query('ALTER TABLE activation_keys MODIFY COLUMN key_code VARCHAR(64) NOT NULL'); } catch (_) {}
        try { await pool.query('ALTER TABLE activation_keys ADD COLUMN key_type VARCHAR(20) NOT NULL DEFAULT "activation" AFTER key_code'); } catch (_) {}
        try { await pool.query('ALTER TABLE activation_keys ADD COLUMN valid_days INT NULL AFTER expire_date'); } catch (_) {}
        try { await pool.query('ALTER TABLE announcements ADD COLUMN priority INT NOT NULL DEFAULT 0 AFTER show_always'); } catch (_) {}
        try { await pool.query("ALTER TABLE announcements ADD COLUMN color VARCHAR(10) NOT NULL DEFAULT 'green' AFTER priority"); } catch (_) {}
        try { await pool.query("ALTER TABLE users ADD COLUMN playground_declaration VARCHAR(160) NOT NULL DEFAULT '' AFTER username"); } catch (_) {}
        try {
            await pool.query("UPDATE activation_keys SET key_type = 'activation' WHERE key_type IS NULL OR key_type = ''");
            await pool.query(`
                UPDATE activation_keys
                SET valid_days = GREATEST(1, CEIL(TIMESTAMPDIFF(SECOND, created_at, expire_date) / 86400))
                WHERE valid_days IS NULL
            `);
            await pool.query('UPDATE activation_keys SET valid_days = 30 WHERE valid_days IS NULL OR valid_days < 1');
        } catch (migrationError) {
            console.error('activation_keys migration warning:', migrationError.message);
        }
        console.log('✅ 数据库连接池已创建');
        try { await pool.query('ALTER TABLE activation_keys ADD COLUMN disabled BOOLEAN DEFAULT FALSE COMMENT "管理员手动禁用" AFTER used_at'); } catch (_) {}
    } catch (error) {
        console.error('❌ 数据库连接失败:', error.message);
        process.exit(1);
    }
}

async function ensurePlaygroundTable() {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS playground_invites (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                inviter_user_id INT NOT NULL,
                invitee_user_id INT NOT NULL,
                game_type VARCHAR(40) NOT NULL,
                message VARCHAR(300) NOT NULL DEFAULT '',
                status VARCHAR(16) NOT NULL DEFAULT 'pending',
                expires_at DATETIME NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                responded_at DATETIME NULL,
                INDEX idx_playground_invitee (invitee_user_id, status, expires_at),
                INDEX idx_playground_inviter (inviter_user_id, status, created_at),
                CONSTRAINT fk_playground_inviter FOREIGN KEY (inviter_user_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_playground_invitee FOREIGN KEY (invitee_user_id) REFERENCES users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        try { await pool.query("ALTER TABLE playground_invites ADD COLUMN room_id VARCHAR(16) NULL AFTER message"); } catch (_) {}
        console.log('✔ 游乐场邀请表已确认');
    } catch (e) {
        console.error('✘ 初始化游乐场邀请表失败:', e.message);
    }
}

async function ensurePlaygroundMatchesTable() {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS playground_matches (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                room_id VARCHAR(16) NOT NULL UNIQUE,
                game_type VARCHAR(40) NOT NULL DEFAULT 'tang_wang',
                host_user_id INT NOT NULL,
                guest_user_id INT NULL,
                question_count TINYINT UNSIGNED NOT NULL DEFAULT 10,
                speed_seconds TINYINT UNSIGNED NOT NULL DEFAULT 5,
                questions_json MEDIUMTEXT NOT NULL,
                host_result_json TEXT NULL,
                guest_result_json TEXT NULL,
                status VARCHAR(16) NOT NULL DEFAULT 'waiting',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                started_at DATETIME NULL,
                finished_at DATETIME NULL,
                INDEX idx_playground_match_host (host_user_id, created_at),
                INDEX idx_playground_match_guest (guest_user_id, created_at),
                CONSTRAINT fk_playground_match_host FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_playground_match_guest FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE SET NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        console.log('✔ 游乐场比赛表已确认');
    } catch (e) {
        console.error('✘ 初始化游乐场比赛表失败:', e.message);
    }
}

// 密码哈希：sha256(salt + password)，salt 与哈希以 "salt$hash" 存储
const LEGACY_SALT_LEN = 32; // hex 字符数（16 字节）
function hashPassword(password, salt) {
    const useSalt = salt || crypto.randomBytes(16).toString('hex');
    const digest = crypto.createHash('sha256').update(useSalt + password).digest('hex');
    return `${useSalt}$${digest}`;
}
// 校验：兼容旧的无 salt sha256 记录（一次性升级）
function verifyPassword(password, stored) {
    if (!stored) return false;
    if (stored.includes('$')) {
        const [salt, digest] = stored.split('$');
        return crypto.createHash('sha256').update(salt + password).digest('hex') === digest;
    }
    // legacy: 纯 sha256（无 salt）
    return crypto.createHash('sha256').update(password).digest('hex') === stored;
}

// 生成激活密钥
function generateKey() {
    return crypto.randomBytes(16).toString('hex').toUpperCase();
}

// 只为全新数据库创建第一个管理员，已有账号沿用原密码。
async function ensureDefaultAdmin() {
    const [rows] = await pool.query('SELECT 1 FROM admins LIMIT 1');
    if (rows.length > 0) return;

    const username = requireEnv('DRC_ADMIN_USERNAME').trim();
    const password = requireEnv('DRC_ADMIN_PASSWORD');
    await pool.query(
        'INSERT IGNORE INTO admins (username, password_hash) VALUES (?, ?)',
        [username, hashPassword(password)]
    );
    console.log('✅ 初始管理员账号已创建');
}

// 初始化聊天/群/好友/私聊/已读表
async function ensureChatTable() {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS chat_messages (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                username VARCHAR(50) NOT NULL,
                content TEXT NOT NULL,
                is_admin BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_chat_created (created_at),
                INDEX idx_chat_id (id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS friend_requests (
                id INT AUTO_INCREMENT PRIMARY KEY,
                from_username VARCHAR(50) NOT NULL,
                to_username VARCHAR(50) NOT NULL,
                status VARCHAR(10) NOT NULL DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_friend_req (from_username, to_username),
                INDEX idx_from (from_username),
                INDEX idx_to (to_username),
                INDEX idx_status (status)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS private_messages (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                from_username VARCHAR(50) NOT NULL,
                to_username VARCHAR(50) NOT NULL,
                conversation_id VARCHAR(120) NOT NULL,
                content TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_conv (conversation_id),
                INDEX idx_created (created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS user_chat_read (
                username VARCHAR(50) NOT NULL,
                chat_type VARCHAR(64) NOT NULL DEFAULT 'group',
                last_read_id BIGINT NOT NULL DEFAULT 0,
                PRIMARY KEY (username, chat_type)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        // user_chat_read.chat_type 加宽到 64（群 id group:<id> 与私聊哈希会话 ID 用）
        const [ctCols] = await pool.query("SHOW COLUMNS FROM user_chat_read LIKE 'chat_type'");
        if (ctCols.length > 0 && ctCols[0].Type !== 'varchar(64)') {
            await pool.query('ALTER TABLE user_chat_read MODIFY chat_type VARCHAR(64) NOT NULL');
        }
        await pool.query(`
            CREATE TABLE IF NOT EXISTS \`groups\` (
                id INT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                description VARCHAR(500) DEFAULT '',
                avatar_color VARCHAR(20) DEFAULT '#2B6ED7',
                owner_username VARCHAR(50) NOT NULL,
                is_default BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_owner (owner_username)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS group_members (
                group_id INT NOT NULL,
                username VARCHAR(50) NOT NULL,
                role VARCHAR(10) NOT NULL DEFAULT 'member',
                label_text VARCHAR(20) DEFAULT NULL,
                label_color VARCHAR(20) DEFAULT NULL,
                joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (group_id, username),
                FOREIGN KEY (group_id) REFERENCES \`groups\`(id) ON DELETE CASCADE,
                INDEX idx_username (username)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        // chat_messages 加 group_id 列（幂等迁移）
        const [cols] = await pool.query('SHOW COLUMNS FROM chat_messages LIKE "group_id"');
        if (cols.length === 0) {
            await pool.query('ALTER TABLE chat_messages ADD COLUMN group_id INT NULL');
        }
        for (const table of ['chat_messages', 'private_messages']) {
            const [typeCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'message_type'`);
            if (typeCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN message_type VARCHAR(20) NOT NULL DEFAULT 'text'`);
            const [imageCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'image_file'`);
            if (imageCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN image_file VARCHAR(255) NULL`);
            const [expiryCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'image_expires_at'`);
            if (expiryCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN image_expires_at DATETIME NULL`);
            const [audioCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'audio_file'`);
            if (audioCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN audio_file VARCHAR(255) NULL`);
            const [audioSizeCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'audio_size'`);
            if (audioSizeCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN audio_size BIGINT DEFAULT 0`);
            const [audioNameCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'audio_name'`);
            if (audioNameCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN audio_name VARCHAR(255) NULL`);
            const [audioExpiryCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'audio_expires_at'`);
            if (audioExpiryCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN audio_expires_at DATETIME NULL`);
            // 撤回（软删除）：保留行用于渲染"消息已撤回"，只标记删除时间与操作人
            const [deletedCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'deleted_at'`);
            if (deletedCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN deleted_at DATETIME NULL`);
            const [deletedByCols] = await pool.query(`SHOW COLUMNS FROM ${table} LIKE 'deleted_by'`);
            if (deletedByCols.length === 0) await pool.query(`ALTER TABLE ${table} ADD COLUMN deleted_by VARCHAR(50) NULL`);
        }
        console.log('✅ 聊天/群/好友/私聊/已读表已确认');
    } catch (e) {
        console.error('⚠️ 初始化聊天表失败:', e.message);
    }
}

// 确保存在默认群（官方群），并返回其 id
async function ensureDefaultGroup() {
    try {
        await pool.query(
            'INSERT INTO `groups` (name, description, avatar_color, owner_username, is_default) SELECT ?, ?, ?, ?, TRUE FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `groups` WHERE is_default = TRUE)',
            ['官方群', 'DRC Manager 官方交流群', '#2B6ED7', 'system']
        );
        const [existing] = await pool.query('SELECT id FROM `groups` WHERE is_default = TRUE ORDER BY id ASC LIMIT 1');
        return existing.length > 0 ? existing[0].id : null;
    } catch (e) {
        console.error('⚠️ 初始化默认群失败:', e.message);
        return null;
    }
}

// 确保用户已加入默认群
async function ensureUserInDefaultGroup(username) {
    try {
        const gid = await ensureDefaultGroup();
        if (!gid) return;
        await pool.query(
            'INSERT IGNORE INTO group_members (group_id, username, role) VALUES (?, ?, ?)',
            [gid, username, 'member']
        );
    } catch (_) {}
}

// 平台管理员自动加入所有群（角色 admin），
// 使管理员在群成员列表中可见、可被设置彩色标签（TG 风格），
// 管理员自己也能在 App 群设置页给自己加标签。
async function ensureAdminsInAllGroups() {
    try {
        const [admins] = await pool.query('SELECT username FROM admins');
        if (admins.length === 0) return;
        const [groups] = await pool.query('SELECT id FROM `groups`');
        for (const g of groups) {
            for (const a of admins) {
                await pool.query(
                    'INSERT IGNORE INTO group_members (group_id, username, role) VALUES (?, ?, ?)',
                    [g.id, a.username, 'admin']
                );
            }
        }
        console.log(`✅ 平台管理员已加入全部群（${admins.length} 名管理员）`);
    } catch (e) {
        console.error('⚠️ 平台管理员入群失败:', e.message);
    }
}

async function isAdminUser(username) {
    const [rows] = await pool.query('SELECT id FROM admins WHERE username = ?', [username]);
    return rows.length > 0;
}

async function isGroupOwner(groupId, username) {
    const [rows] = await pool.query(
        'SELECT role FROM group_members WHERE group_id = ? AND username = ?',
        [groupId, username]
    );
    return rows.length > 0 && rows[0].role === 'owner';
}

async function isGroupMember(groupId, username) {
    const [rows] = await pool.query(
        'SELECT role FROM group_members WHERE group_id = ? AND username = ?',
        [groupId, username]
    );
    return rows.length > 0;
}

async function getMyGroupIds(username) {
    const [rows] = await pool.query(
        'SELECT group_id FROM group_members WHERE username = ? ORDER BY group_id ASC',
        [username]
    );
    return rows.map(r => r.group_id);
}

async function getGroupMemberLimit(groupId) {
    const [g] = await pool.query('SELECT owner_username, is_default FROM `groups` WHERE id = ?', [groupId]);
    if (g.length === 0) return null;
    if (g[0].is_default) return Infinity; // 默认群不限制
    const ownerIsAdmin = await isAdminUser(g[0].owner_username);
    return ownerIsAdmin ? 500 : 20;
}

// 会话 ID：对排序后的两个用户名做 SHA-256，取前 32 位十六进制。
// 旧版用 `a_b` 下划线拼接，两个用户名都允许包含 `_`，会出现
// （a_b, c）与（a, b_c）碰撞串话，且超长用户名会超出 chat_type 列宽。
// 哈希格式长度固定、无歧义，彻底消除这两类问题。
function conversationId(a, b) {
    const [x, y] = [String(a), String(b)].sort();
    return crypto.createHash('sha256').update(`${x}\u0000${y}`).digest('hex').slice(0, 32);
}

// 启动时把存量私聊消息的旧版会话 ID（a_b 拼接）迁移为哈希格式。
// 按 from/to 用户名精确重写（不依赖旧 ID 字符串本身），幂等可重复执行。
// user_chat_read 里旧版私聊游标无法从字符串可靠还原，保留即可（新写入会另建行）。
async function migrateConversationIds() {
    try {
        const [rows] = await pool.query('SELECT DISTINCT from_username, to_username FROM private_messages');
        let updated = 0;
        for (const r of rows) {
            const newId = conversationId(r.from_username, r.to_username);
            const [res] = await pool.query(
                'UPDATE private_messages SET conversation_id = ? WHERE from_username = ? AND to_username = ? AND conversation_id <> ?',
                [newId, r.from_username, r.to_username, newId]
            );
            updated += res.affectedRows;
        }
        if (rows.length > 0) console.log(`✅ 私聊会话 ID 已迁移：${rows.length} 对会话，${updated} 条消息`);
    } catch (e) {
        console.error('⚠️ 私聊会话 ID 迁移失败:', e.message);
    }
}

// 确保 mdm_devices 有「当前前台应用」列（旧库升级用；新库见 database.sql）
async function ensureMdmDeviceColumns() {
    const columns = [
        ['current_app', 'VARCHAR(160) DEFAULT NULL'],
        ['current_app_name', 'VARCHAR(160) DEFAULT NULL'],
        ['current_app_at', 'BIGINT DEFAULT NULL']
    ];
    for (const [name, definition] of columns) {
        try {
            await pool.query(`ALTER TABLE mdm_devices ADD COLUMN ${name} ${definition}`);
        } catch (_) {
            // 已存在则忽略
        }
    }
}

// 确保设备事件日志表存在（拦截事件 / MDM 通信日志 / 手动弹窗记录）
async function ensureMdmEventTable() {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS mdm_blocked_events (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                device_id VARCHAR(64) NOT NULL,
                event_type VARCHAR(50) NOT NULL DEFAULT 'blocked_command',
                title VARCHAR(200) DEFAULT '',
                detail TEXT,
                level VARCHAR(10) DEFAULT 'info',
                created BIGINT DEFAULT 0,
                source_event_id BIGINT DEFAULT NULL,
                UNIQUE KEY uq_mdm_blocked_source (source_event_id),
                INDEX idx_mdm_blocked_device (device_id),
                INDEX idx_mdm_blocked_created (created)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS mdm_event_logs (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                device_id VARCHAR(64) NOT NULL,
                event_type VARCHAR(50) NOT NULL DEFAULT 'blocked_command',
                title VARCHAR(200) DEFAULT '',
                detail TEXT,
                level VARCHAR(10) DEFAULT 'info',
                created BIGINT DEFAULT 0,
                INDEX idx_mdm_evt_device (device_id),
                INDEX idx_mdm_evt_type (event_type),
                INDEX idx_mdm_evt_created (created)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS mdm_local_logs (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                device_id VARCHAR(64) NOT NULL,
                file_name VARCHAR(120) NOT NULL,
                file_size BIGINT DEFAULT 0,
                file_mtime BIGINT DEFAULT 0,
                has_content TINYINT(1) DEFAULT 0,
                uploaded_at BIGINT DEFAULT 0,
                UNIQUE KEY uq_mdm_local_file (device_id, file_name),
                INDEX idx_mdm_local_device (device_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        // 旧版 blocked_command 曾与 MDM 通信日志同表，这里幂等迁移到独立表并清理旧表
        // 兼容拆分前创建的 mdm_blocked_events 表，旧表可能没有迁移去重字段。
        try {
            await pool.query('ALTER TABLE mdm_blocked_events ADD COLUMN source_event_id BIGINT DEFAULT NULL');
        } catch (_) {}
        try {
            await pool.query('ALTER TABLE mdm_blocked_events ADD UNIQUE KEY uq_mdm_blocked_source (source_event_id)');
        } catch (_) {}
        await pool.query(`
            INSERT INTO mdm_blocked_events
                (device_id, event_type, title, detail, level, created, source_event_id)
            SELECT device_id, event_type, title, detail, level, created, id
            FROM mdm_event_logs
            WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'
            ON DUPLICATE KEY UPDATE source_event_id = VALUES(source_event_id)
        `);
        await pool.query(`DELETE FROM mdm_event_logs WHERE event_type = 'blocked_command' OR event_type LIKE 'blocked\\_%'`);
        console.log('✔ MDM 事件日志表已确认（拦截日志与通信日志均永久累计保留）');
    } catch (e) {
        console.error('✘ 初始化 MDM 事件日志表失败:', e.message);
    }
}

module.exports = {
    pool,
    initDatabase,
    hashPassword,
    verifyPassword,
    generateKey,
    ensureDefaultAdmin,
    ensureChatTable,
    ensureMdmDeviceColumns,
    ensureMdmEventTable,
    ensureDefaultGroup,
    ensureUserInDefaultGroup,
    ensureAdminsInAllGroups,
    isAdminUser,
    isGroupOwner,
    isGroupMember,
    getMyGroupIds,
    getGroupMemberLimit,
    conversationId,
    migrateConversationIds,
    ensurePlaygroundTable,
    ensurePlaygroundMatchesTable
};
