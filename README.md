# Daylog — 极简待办与日历复盘

一个极简现代风（Things 3 / Linear 风格）的个人网页待办应用，支持 PC 与移动端自适应、PWA 主屏秒开、昨日未完成自动顺延、按日历复盘每日完成记录。

## 功能特性

- **极速录入与完成**：打开即写、回车保存、点击完成、双击行内编辑，按 `/` 快捷键直接聚焦输入框。
- **昨日未完成自动顺延**：未完成的待办会自动保留在今日列表中，并附带轻量的来源天数标签（如 `昨日`、`3天前`）。
- **日历复盘**：月视图清晰标出有完成记录的日期，点击任意一天即可查看当天完成了什么以及完成时间。
- **单人密码保护**：通过 `.env` 配置 `APP_PASSWORD`，登录后保持 30 天安全会话（HttpOnly Cookie + 登录限流）。
- **PC & 移动端 + PWA**：支持浅色/暗黑模式一键切换，手机浏览器「添加到主屏幕」即可像原生 App 一样使用。
- **零编译、极轻量**：单进程 Node.js + SQLite 单文件存储（`data/daylog.sqlite`），内存占用极低，备份只需复制一个文件。

## 本地运行

```bash
npm install
cp .env.example .env   # 编辑 .env 设置你的 APP_PASSWORD
npm start
```

访问 `http://localhost:3100`。

## 阿里云同机部署（与 etf-strategy 共存）

默认端口为 **`3100`**，与 `etf-strategy`（`5000` 端口）完全隔离。

### 1. 拉取代码并安装依赖

```bash
cd /opt
git clone https://github.com/doshao2012/daylog.git
cd daylog
npm install --omit=dev
cp .env.example .env
```

编辑 `.env`，务必修改 `APP_PASSWORD` 和 `SESSION_SECRET`：

```env
PORT=3100
APP_PASSWORD=你的强密码
SESSION_SECRET=随便敲一串32位以上的随机字符
DB_PATH=./data/daylog.sqlite
```

### 2. 后台常驻运行（二选一）

**方式 A：使用 PM2（推荐）**

```bash
npm install -g pm2   # 如已安装可跳过
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

**方式 B：使用 systemd**

```bash
sudo cp deploy/daylog.service /etc/systemd/system/daylog.service
sudo systemctl daemon-reload
sudo systemctl enable --now daylog
sudo systemctl status daylog
```

### 3. 公网访问

- **直接 IP + 端口访问**：在阿里云安全组放行 `3100` 端口，即可通过 `http://<服务器IP>:3100` 访问。
- **域名 + HTTPS 访问（推荐，完整支持手机 PWA）**：参考 `deploy/nginx.conf.example` 配置 Nginx 反向代理到 `127.0.0.1:3100`。

## 数据备份

所有待办数据都保存在 `data/daylog.sqlite` 单文件中，定期复制该文件即可完成备份。
