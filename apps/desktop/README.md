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

应用通过 `app.setAsDefaultProtocolClient("kqa")` 注册 `kqa://` 协议（macOS 打包后通过 Info.plist 注册，开发模式下 macOS 对未打包应用的协议注册有限制）。

支持的 Deep Link 形式：

| 链接                                                              | 行为                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `kqa://chat`、`kqa:///documents`                                  | 校验登录态后进入对应功能区                                                         |
| `kqa://open?path=/settings`                                       | 跳转到指定站内相对路径（拒绝 `//`、外部域名与反斜杠路径）                          |
| `kqa://auth/callback?code=...`                                    | 转发到 Web 端 `/api/auth/callback` 完成 PKCE 会话交换                              |
| `kqa://auth/callback#access_token=...&refresh_token=...&next=...` | 浏览器登录成功后回传令牌，桌面端调用 `/api/auth/session` 建立 Cookie 并进入 `next` |

### macOS 浏览器登录回跳

未登录时桌面端会显示内置引导页，点击后通过 `shell.openExternal` 打开 `AUTH_APP_URL/signin?client=desktop&next=...`。浏览器登录成功后跳转到 `kqa://auth/callback#...`，由操作系统唤起桌面端。

> [!NOTE]
> macOS 要求应用包的 `Info.plist` 声明 `CFBundleURLTypes` 才能接管自定义协议；直接用 `electron .` 开发时，默认 Bundle ID 为 `com.github.Electron`，若本机安装了同样沿用默认 Bundle ID 的应用（例如微信开发者工具 `wechatwebdevtools.app`），系统可能把 `kqa://` 路由到该应用。如需在 macOS 本地完整验证浏览器登录回跳，可构建免安装应用包（独立 Bundle ID `com.kqa.desktop`）后启动一次：
>
> ```bash
> # 先停掉正在运行的 pnpm --filter @kqa/desktop dev（共用 userData 与单实例锁）
> cd apps/desktop
> CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --dir
> open "release/mac-arm64/Knowledge QA.app"
> ```
>
> 启动时会打印 `[desktop] kqa:// protocol registered: true` 并将 `kqa://` 默认处理器切换为 Knowledge QA。国内网络下载 Electron 超时时可加 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。若后台存在无头浏览器进程导致点击后未弹出窗口，可点登录页下方的“复制登录链接手动打开”。

手动验证（已安装并打包/注册协议后）：

```bash
# 未登录时触发：窗口聚焦并进入 /signin?next=%2Fchat，登录成功后自动进入 /chat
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
