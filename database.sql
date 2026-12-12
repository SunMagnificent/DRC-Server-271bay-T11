-- DRC Manager 数据库结构

-- 用户表
CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    playground_declaration VARCHAR(160) NOT NULL DEFAULT '',
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_login TIMESTAMP NULL,
    is_active BOOLEAN DEFAULT TRUE,
    device_id VARCHAR(100),
    INDEX idx_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 激活密钥表
CREATE TABLE IF NOT EXISTS activation_keys (
    id INT AUTO_INCREMENT PRIMARY KEY,
    key_code VARCHAR(64) UNIQUE NOT NULL,
    key_type VARCHAR(20) NOT NULL DEFAULT 'activation',
    user_id INT NULL,
    expire_date DATETIME NOT NULL,
    valid_days INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    is_used BOOLEAN DEFAULT FALSE,
    used_at TIMESTAMP NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_key_code (key_code),
    INDEX idx_expire_date (expire_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 公告表
CREATE TABLE IF NOT EXISTS announcements (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    content TEXT NOT NULL,
    publish_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    show_always BOOLEAN DEFAULT FALSE COMMENT '是否每次都显示',
    priority INT NOT NULL DEFAULT 0 COMMENT '公告显示优先级，数值越大越靠前',
    color VARCHAR(10) NOT NULL DEFAULT 'green' COMMENT 'green/orange',
    version INT NOT NULL COMMENT '公告版本号，用于客户端判断是否看过',
    is_active BOOLEAN DEFAULT TRUE,
    update_type VARCHAR(10) DEFAULT NULL COMMENT 'update: forced/nonforced',
    update_version_code INT DEFAULT NULL COMMENT '强制更新的目标 versionCode',
    update_url VARCHAR(500) DEFAULT NULL COMMENT 'APK 下载直链',
    update_title VARCHAR(200) DEFAULT NULL COMMENT '更新标题',
    INDEX idx_version (version),
    INDEX idx_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 权限表
CREATE TABLE IF NOT EXISTS permissions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    permission_name VARCHAR(50) NOT NULL COMMENT '权限名称，如: fuck_wangbaosen',
    granted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    granted_by VARCHAR(50) DEFAULT 'admin',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE KEY unique_user_permission (user_id, permission_name),
    INDEX idx_user_id (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 操作日志表
CREATE TABLE IF NOT EXISTS operation_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    username VARCHAR(50),
    action VARCHAR(100) NOT NULL COMMENT '操作类型',
    details TEXT COMMENT '操作详情',
    ip_address VARCHAR(45),
    device_info VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    INDEX idx_user_id (user_id),
    INDEX idx_created_at (created_at),
    INDEX idx_action (action)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 管理员表
CREATE TABLE IF NOT EXISTS admins (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_login TIMESTAMP NULL,
    INDEX idx_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 首次启动时由环境变量指定的账号初始化管理员。
-- 不在此处插入哈希值，避免占位符与实际算法不匹配

-- ============ MDM 远程管控平台表 ============

-- MDM 设备表
CREATE TABLE IF NOT EXISTS mdm_devices (
    device_id VARCHAR(64) PRIMARY KEY,
    device_name VARCHAR(100) DEFAULT '',
    model VARCHAR(100) DEFAULT '',
    brand VARCHAR(50) DEFAULT '',
    android_version VARCHAR(20) DEFAULT '',
    host_package VARCHAR(100) DEFAULT '',
    last_online BIGINT DEFAULT 0,
    current_app VARCHAR(160) DEFAULT NULL,
    current_app_name VARCHAR(160) DEFAULT NULL,
    current_app_at BIGINT DEFAULT NULL,
    INDEX idx_mdm_last_online (last_online)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 设备用户信息
CREATE TABLE IF NOT EXISTS mdm_user_info (
    device_id VARCHAR(64) PRIMARY KEY,
    account VARCHAR(100) DEFAULT '',
    nick_name VARCHAR(100) DEFAULT '',
    class_name VARCHAR(100) DEFAULT '',
    school_name VARCHAR(100) DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 设备应用列表
CREATE TABLE IF NOT EXISTS mdm_apps (
    id INT AUTO_INCREMENT PRIMARY KEY,
    device_id VARCHAR(64) NOT NULL,
    app_name VARCHAR(200) DEFAULT '',
    package_name VARCHAR(200) DEFAULT '',
    INDEX idx_mdm_apps_device (device_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 待执行命令
CREATE TABLE IF NOT EXISTS mdm_commands (
    id VARCHAR(64) PRIMARY KEY,
    type VARCHAR(50) NOT NULL,
    target VARCHAR(64) DEFAULT 'all',
    params TEXT DEFAULT '{}',
    created BIGINT DEFAULT 0,
    INDEX idx_mdm_cmd_created (created),
    INDEX idx_mdm_cmd_target (target)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 命令执行结果
CREATE TABLE IF NOT EXISTS mdm_command_results (
    id INT AUTO_INCREMENT PRIMARY KEY,
    cmd_id VARCHAR(64) NOT NULL,
    device_id VARCHAR(64) NOT NULL,
    success TINYINT(1) DEFAULT 0,
    result TEXT DEFAULT '',
    timestamp BIGINT DEFAULT 0,
    INDEX idx_mdm_result_device (device_id),
    INDEX idx_mdm_result_cmd (cmd_id),
    INDEX idx_mdm_result_ts (timestamp)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 指令拦截日志（无上限，永久保留）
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MDM 通信日志 / 手动弹窗记录（保留最近 20000 条）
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 设备本地日志文件元数据（文件内容保存于 DRCServer/data/local_logs/ 下）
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 聊天消息表
CREATE TABLE IF NOT EXISTS chat_messages (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL,
    content TEXT NOT NULL,
    is_admin BOOLEAN DEFAULT FALSE,
    group_id INT NULL,
    message_type VARCHAR(20) NOT NULL DEFAULT 'text',
    image_file VARCHAR(255) NULL,
    image_expires_at DATETIME NULL,
    audio_file VARCHAR(255) NULL,
    audio_size BIGINT DEFAULT 0,
    audio_name VARCHAR(255) NULL,
    audio_expires_at DATETIME NULL,
    deleted_at DATETIME NULL,
    deleted_by VARCHAR(50) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_chat_created (created_at),
    INDEX idx_chat_id (id),
    INDEX idx_chat_group (group_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 好友关系表
CREATE TABLE IF NOT EXISTS friend_requests (
    id INT AUTO_INCREMENT PRIMARY KEY,
    from_username VARCHAR(50) NOT NULL,
    to_username VARCHAR(50) NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_friend_req (from_username, to_username),
    INDEX idx_from (from_username),
    INDEX idx_to (to_username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 私聊消息表
CREATE TABLE IF NOT EXISTS private_messages (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    from_username VARCHAR(50) NOT NULL,
    to_username VARCHAR(50) NOT NULL,
    conversation_id VARCHAR(120) NOT NULL,
    content TEXT NOT NULL,
    message_type VARCHAR(20) NOT NULL DEFAULT 'text',
    image_file VARCHAR(255) NULL,
    image_expires_at DATETIME NULL,
    audio_file VARCHAR(255) NULL,
    audio_size BIGINT DEFAULT 0,
    audio_name VARCHAR(255) NULL,
    audio_expires_at DATETIME NULL,
    deleted_at DATETIME NULL,
    deleted_by VARCHAR(50) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_conv (conversation_id),
    INDEX idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 已读游标表（chat_type: group / group:<id> / 私聊 32 位哈希会话 ID）
CREATE TABLE IF NOT EXISTS user_chat_read (
    username VARCHAR(50) NOT NULL,
    chat_type VARCHAR(64) NOT NULL DEFAULT 'group',
    last_read_id BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (username, chat_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 群聊表
CREATE TABLE IF NOT EXISTS `groups` (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(500) DEFAULT '',
    avatar_color VARCHAR(20) DEFAULT '#2B6ED7',
    owner_username VARCHAR(50) NOT NULL,
    is_default BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_owner (owner_username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 群成员表
CREATE TABLE IF NOT EXISTS group_members (
    group_id INT NOT NULL,
    username VARCHAR(50) NOT NULL,
    role VARCHAR(10) NOT NULL DEFAULT 'member',
    label_text VARCHAR(20) DEFAULT NULL,
    label_color VARCHAR(20) DEFAULT NULL,
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, username),
    FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
    INDEX idx_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 插入示例公告
INSERT INTO announcements (title, content, version, show_always) VALUES
('欢迎使用 DRC Manager', '欢迎使用 DRC Manager 设备管理系统。请确保仅在已获授权的设备上进行管理操作。\n\n功能特性：\n1. Device Owner 设备管理\n2. 应用安装与管理\n3. 策略同步\n4. 高级维护功能', 1, FALSE);

-- 游乐场邀请表（房间码可关联唐王争霸赛）
CREATE TABLE IF NOT EXISTS playground_invites (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    inviter_user_id INT NOT NULL,
    invitee_user_id INT NOT NULL,
    game_type VARCHAR(40) NOT NULL,
    message VARCHAR(300) NOT NULL DEFAULT '',
    room_id VARCHAR(16) NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    responded_at DATETIME NULL,
    INDEX idx_playground_invitee (invitee_user_id, status, expires_at),
    INDEX idx_playground_inviter (inviter_user_id, status, created_at),
    FOREIGN KEY (inviter_user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (invitee_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 唐王争霸赛房间与结果（题目由主机通过 WebRTC DataChannel 发送，服务端只保存配置和结果）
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
    FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (guest_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
