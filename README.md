# DRC Server 271BAY-T11第三方管控 服务端

DRC Server 是 DRC Manager 的自托管服务端，使用 Node.js、Express、MySQL、EJS 和 WebSocket。它提供帐号与激活密钥管理、设备管理后台、实时设备连接、聊天及游乐场。

## 准备环境

- Node.js 22.13 或更新版本，以及 npm。
- MySQL 8.0 和 MySQL 命令行客户端。

从本仓库根目录打开 MySQL 客户端，创建专用数据库与服务帐号。下面以同机部署为例，请先替换 SQL 中的密码占位值。

~~~sql
CREATE DATABASE drc CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'drc'@'127.0.0.1' IDENTIFIED BY '替换为独立的数据库密码';
GRANT ALL PRIVILEGES ON drc.* TO 'drc'@'127.0.0.1';
USE drc;
SOURCE database.sql;
~~~

## 配置并启动

1. 把 [`.env.example`](.env.example) 复制为 `.env`。填写数据库配置和初始管理员用户名、密码。
2. 为 `DRC_TOKEN_SECRET` 和 `SESSION_SECRET` 各生成一个独立随机值。下面的命令会输出两行值。
3. 在仓库根目录安装依赖并启动服务。

~~~sh
node -e "for (let i = 0; i < 2; i++) console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm ci
npm start
~~~

服务默认监听 `127.0.0.1:5330`。浏览器访问 [管理后台](http://localhost:5330/admin)，用首次启动时创建的管理员账号登录。注册入口为 `/register`，游乐场为 `/playground/`。数据库已有管理员时，启动会沿用现有账号和密码。首次成功启动后，可从 `.env` 移除 `DRC_ADMIN_USERNAME` 和 `DRC_ADMIN_PASSWORD`。

| 变量 | 用途 |
| --- | --- |
| `HOST`、`PORT` | 监听地址与端口 |
| `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME` | MySQL 连接配置 |
| `DRC_TOKEN_SECRET`、`SESSION_SECRET` | API 令牌和管理后台会话的签名密钥 |
| `DRC_ADMIN_USERNAME`、`DRC_ADMIN_PASSWORD` | 在空管理员表中创建初始账号 |
| `PLAYGROUND_ADMIN_USERNAME` | 可选，启用游乐场独立管理员入口并绑定一个已有玩家账号 |
| `SPEAR_DEBUG_PASSWORD` | 可选，为小游戏长矛对决的联机调试功能配置密码 |

## 和客户端一起使用

在独立项目 **DRC Manager** 构建并安装 Android 客户端，把登录页的「服务器地址」设为本服务的根地址。正式部署建议在服务前配置 HTTPS 反向代理，保留请求的 `Host`，传递 `X-Forwarded-Proto`，并将 `/ws` 和所有 `/ws/…` 路径的 WebSocket 升级请求转发到同一 Node.js 实例。管理后台、API、游乐场可通过同一个站点对外提供。

服务运行后会在 `data/` 下写入会话、上传文件、设备日志及其他运行数据。运营时按需备份该目录和 MySQL 数据库。`.env`、`data/` 和数据库导出应留在部署环境中。仓库里的 `database.sql` 是空库初始化脚本，带有一条公开的示例公告。

## 许可证

DRC Server 按 **ISC License** 发布，完整条款见仓库根目录的 [LICENSE](LICENSE)。`package.json` 中的许可证标记与此一致。

## 开发和测试

~~~sh
npm run dev
npm run verify
~~~

测试覆盖路由清单、模拟数据库情况下的 HTTP 响应、聊天策略、密钥和游乐场逻辑。服务端的主要入口为 `server.js`，HTTP 路由位于 `routes/`，WebSocket 处理位于 `ws/`。
