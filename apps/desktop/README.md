# @kqa/desktop

基于 Electron 的桌面客户端外壳，直接加载现有的 Next.js Web 应用，共享 Supabase Auth 会话，并支持 `kqa://` Deep Link 与登录拦截。

## 启动方式

确保已在仓库根目录执行 `pnpm install`。桌面端提供两个启动脚本：

```bash
# 1. 本地开发模式（默认）：加载 http://app.lvh.me:3100，登录跳转 http://auth.lvh.me:3001
# 请先保持根目录 pnpm dev 运行
pnpm --filter @kqa/desktop dev

# 2. 线上模式：读取根目录 .env.production 中的 WEB_APP_URL / AUTH_APP_URL
# 也可用环境变量覆盖：WEB_APP_URL=https://your-app.vercel.app pnpm --filter @kqa/desktop dev:online
pnpm --filter @kqa/desktop dev:online
```

## Deep Link

应用通过 `app.setAsDefaultProtocolClient("kqa")` 注册 `kqa://` 协议。macOS 的开发启动脚本会生成并启动带独立 Bundle ID `com.kqa.desktop.dev` 的 Knowledge QA 应用包，首次启动会将该应用包缓存到 `apps/desktop/node_modules/.cache/`。

支持的 Deep Link 形式：

| 链接                                                              | 行为                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `kqa://chat`、`kqa:///documents`                                  | 校验登录态后进入对应功能区                                                         |
| `kqa://open?path=/settings`                                       | 跳转到指定站内相对路径（拒绝 `//`、外部域名与反斜杠路径）                          |
| `kqa://auth/callback?code=...`                                    | 转发到 Web 端 `/api/auth/callback` 完成 PKCE 会话交换                              |
| `kqa://auth/callback#access_token=...&refresh_token=...&next=...` | 浏览器登录成功后回传令牌，桌面端调用 `/api/auth/session` 建立 Cookie 并进入 `next` |

### macOS 浏览器登录回跳

未登录时桌面端会显示内置引导页，点击后通过 `shell.openExternal` 打开 `AUTH_APP_URL/signin?client=desktop&next=...`。浏览器登录成功后跳转到 `kqa://auth/callback#...`，由操作系统唤起桌面端。

如果正在运行旧的 `electron .` 进程，先退出它，再使用 `pnpm dev_desktop` 或 `pnpm dev_desktop_online` 启动。浏览器弹出应用选择确认时，应用名称应为 Knowledge QA。

启动后可用以下命令验证协议：

```bash
# 未登录时显示桌面登录引导，登录成功后进入 /chat
open "kqa://chat"
```

## 安全边界

- 默认开启 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`；Preload 仅暴露只读的 `window.desktop`（`platform`、`getInfo`、`onDeepLink`）。
- 窗口内仅允许跳转 `WEB_APP_URL` 与 `AUTH_APP_URL` 同源地址；外部 `http(s)` 链接一律交由系统默认浏览器打开。
- 本地模式下通过 PAC 脚本让 `*.lvh.me`、`localhost`、`127.0.0.1` 直连，避免 macOS/Windows 系统代理将本地请求转发为 502；线上模式保持系统代理设置不变。
- 进入功能区前通过 `GET /api/auth/session` 校验登录态；未登录统一跳转 `/signin?next=<path>`。

## 打包

```bash
pnpm --filter @kqa/desktop dist
```

产物输出到 `apps/desktop/release/`（macOS DMG/ZIP、Windows NSIS、Linux AppImage）。生产分发需配置 macOS 签名/公证与 Windows 代码签名证书。

## 下载与安装（GitHub Releases）

正式安装包默认连接线上环境 `https://sp-knowledge-qa-robot.vercel.app`，无需在本地启动 Web 服务。

- 最新版下载页（固定链接，始终指向最新版本）：<https://github.com/kejuqu/sp-knowledge-qa-robot/releases/latest>
- 全部历史版本：<https://github.com/kejuqu/sp-knowledge-qa-robot/releases>

| 平台    | 安装包                                          | 架构说明                                                    |
| ------- | ----------------------------------------------- | ----------------------------------------------------------- |
| macOS   | `Knowledge QA-<version>-universal.dmg` / `.zip` | Universal 通用包，同时支持 Apple 芯片（M 系列）和 Intel Mac |
| Windows | `Knowledge QA Setup <version>.exe`              | 64 位 NSIS 安装程序                                         |
| Linux   | `Knowledge QA-<version>.AppImage`               | 64 位 AppImage，`chmod +x` 后直接运行                       |

### 首次安装提醒（未签名安装包）

当前发布流程未配置 Apple 开发者证书与 Windows 代码签名证书，首次打开可能遇到系统安全提示：

- **macOS**：若提示“无法验证开发者”或“已损坏，无法打开”，在 Finder 中右键 `Knowledge QA.app` 选择“打开”；如仍被拦截，在终端执行：
  ```bash
  xattr -cr "/Applications/Knowledge QA.app"
  ```
- **Windows**：若弹出 SmartScreen“已保护你的电脑”，点击“更多信息 → 仍要运行”。
- **Linux**：为 AppImage 添加可执行权限后运行：
  ```bash
  chmod +x "Knowledge QA-"*.AppImage
  ./Knowledge\ QA-*.AppImage
  ```

### 自动发布安装包

在 GitHub 仓库页面点击 **Releases → Draft a new release**，新建版本标签（如 `v0.1.0`）并点击 **Publish release**，`.github/workflows/release-desktop.yml` 会自动从标签提取版本号，并行构建 macOS / Windows / Linux 安装包并上传到该 Release 附件中。也可以在 **Actions → Release desktop app → Run workflow** 中填写已有标签手动补传产物。

# 日志在哪看

/Users/$username/Library/Logs/@kqa/desktop

桌面端 macOS：~/Library/Logs/@kqa/desktop/main-2026-12-23.log（开发模式下启动终端会打印 logFile= 完整路径）
服务端 项目根 apps/web/logs/server-当天日期.log（即运行 pnpm dev 的目录下）
实时跟踪：tail -f <日志文件>。
