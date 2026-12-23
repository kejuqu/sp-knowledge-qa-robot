# 用户说"发消息没反应"，我却连错误日志都看不到——Electron + Next.js 日志体系实战

> 封面图建议：一台笔记本电脑，屏幕上是一行日志文件，旁边放大镜检查。标题字号大、痛点直白。

## 一、一个真实的凌晨

"在吗？客户端发消息一直转圈，没任何反应。"

收到这条反馈时，我下意识打开了桌面端的"控制台"——然后意识到一件尴尬的事：**这是 Electron 应用，用户那边根本没有 DevTools**。

我们的项目是一个知识问答助手：桌面端是 Electron，网页端是 Next.js，聊天走 `/api/chat` 的 NDJSON 流式接口。本地开发时一切正常，因为错误全打在终端里；可一旦打包给用户，主进程、渲染进程、服务端三层错误就散落在了三个"黑盒"里：

- 桌面端主进程报错 → 用户看不到终端，报错等于没报
- 渲染进程（网页）里 `catch` 到的错误 → 只弹了个 Toast，没留痕
- 服务端流式接口出错 → 错误被吞在 `ReadableStream` 的 `catch` 里，终端一关什么都没了

更要命的是"没反应"这类故障：**没有报错，才是最难受的报错。**

于是有了这篇文章：如何给 Electron + Next.js 项目搭一套"出错必留痕"的日志体系，并且只保留最近 6 天，不让硬盘被日志吃光。

## 二、设计目标：先想清楚再动手

动手前，我们定了四条原则，建议你也先写下来：

**1. 出错必留痕。** 不管错误发生在主进程、渲染进程还是服务端，事后必须能从文件里翻出来。

**2. 能串成时间线。** 桌面端日志和服务端日志要能对上时间戳，才能回答"请求到底到没到服务端"这个关键问题。

**3. 有限保留。** 只保留最近 6 天的日志，单文件限制大小，自动清理——日志是诊断工具，不是数字垃圾。

**4. 日志系统自身绝不添乱。** 写日志失败不能影响业务，任何情况下都不能 `throw`。

最终架构非常简单，三层各管一段：

- **桌面主进程**：electron-log，按天写文件，启动时清理过期日志
- **渲染进程**：console 转发 + 专用 IPC 上报，双保险
- **Next.js 服务端**：零依赖文件日志，只记关键事件和错误

## 三、桌面端：electron-log 打底

Electron 生态里做文件日志，[electron-log](https://github.com/megahertz/electron-log) 基本是标配：零配置就能同时写终端和文件，支持轮转，API 和 console 几乎一样。

安装：

```bash
pnpm --filter @kqa/desktop add electron-log
```

我们的封装只有三个职责：按天分文件、限制单文件大小、启动时清理旧文件。

**1. 按天分文件**——排查问题时"只看当天的文件"比什么都直观：

```ts
// apps/desktop/src/main/logger.ts
import path from "node:path";
import log from "electron-log/main";
import { LOG_RETENTION_DAYS, logDayStamp, pruneOldLogFiles } from "./log-retention";

log.initialize();

// 按天分文件写入（main-2026-12-23.log）
log.transports.file.resolvePathFn = (vars) =>
  path.join(vars.libraryDefaultDir, `main-${logDayStamp()}.log`);
// 单文件超 5MB 自动轮转
log.transports.file.maxSize = 5 * 1024 * 1024;
```

**2. 保留 6 天，多一天都不要。** electron-log 只管轮转不管清理，这部分我们写了个纯函数，只认自己的日志文件名，绝不错删用户文件：

```ts
// apps/desktop/src/main/log-retention.ts
export const LOG_RETENTION_DAYS = 6;

export function pruneOldLogFiles(
  dir: string,
  retentionDays = LOG_RETENTION_DAYS,
  now = new Date(),
): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0; // 目录不存在或不可读
  }
  const cutoff = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
  let deleted = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !/^main-\d{4}-\d{2}-\d{2}(\.old)?\.log$/.test(entry.name)) continue;
    try {
      if (fs.statSync(path.join(dir, entry.name)).mtimeMs < cutoff) {
        fs.rmSync(path.join(dir, entry.name));
        deleted += 1;
      }
    } catch {
      /* 单个文件失败不影响其余 */
    }
  }
  return deleted;
}
```

纯函数 + 临时目录，测试写起来毫无负担：造几个不同修改时间的文件，断言旧的被删、新的留下、不匹配文件名的不动。

**3. 主进程入口统一接入。** 启动信息、未捕获异常、页面崩溃，一个不落：

```ts
// 全局兜底：任何未捕获的异常/Promise 拒绝都写进日志文件
process.on("uncaughtException", (error) =>
  getLogger().error("[desktop] uncaughtException:", error),
);
process.on("unhandledRejection", (reason) =>
  getLogger().error("[desktop] unhandledRejection:", reason),
);

async function startApp() {
  const logger = initLogger(); // 顺带清理 6 天前的旧日志
  logger.info(`[desktop] app starting: version=${app.getVersion()} platform=${process.platform}`);
  // 启动时把日志文件完整路径打出来，排查时不用猜
  logger.info(`[desktop] logFile=${getLogFilePath()}`);
}
```

## 四、渲染进程：让网页里的错误"现身"

Electron 桌面端加载的就是我们的 Web 应用。前端代码出错时（比如聊天请求失败），用户只看到个 Toast，原因无处可查。两招解决：

**第一招：console 转发。** 渲染进程的 `console.warn/error` 自动转发到主进程日志，还带出处文件和行号——前端代码一行不用改：

```ts
win.webContents.on("console-message", (event) => {
  const { level, message, lineNumber, sourceId } = event;
  if (level !== "warning" && level !== "error") return;
  const source = sourceId ? ` (${sourceId}:${lineNumber})` : "";
  getLogger()[level === "error" ? "error" : "warn"](`[renderer] ${message}${source}`);
});
```

> 小坑提醒：Electron 45 里 `console-message` 的事件参数已经换成详情对象（`level` 是字符串），而旧版是位置参数（`level` 是 0–3 的数字）。接入时以自己版本的 `.d.ts` 为准。

**第二招：专用 IPC 上报。** console 转发适合"意外错误"，但像聊天这种关键链路，我们要的是带上下文的结构化记录——会话 ID、请求阶段。preload 里加一个方法：

```ts
// apps/desktop/src/preload/index.ts
log: (level, message) => ipcRenderer.send("desktop:log", level, message),
```

主进程校验来源（只接受主窗口）、校验级别、截断长度：

```ts
ipcMain.on("desktop:log", (event, level: unknown, message: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (level !== "info" && level !== "warn" && level !== "error") return;
  if (typeof message !== "string" || !message) return;
  getLogger()[level](`[renderer] ${message.slice(0, 2000)}`);
});
```

然后在前端聊天流程的关键节点埋点：

```ts
// 聊天请求生命周期：开始 → 收到流 meta → 失败
desktopLog("info", `[chat] request start conversationId=${conversationId ?? "new"}`);
desktopLog("info", `[chat] stream meta conversationId=${meta.conversationId}`);
desktopLog("error", `[chat] send failed: ${error.message}`);
```

注意这里用 `bridge?.log?.()` 可选调用——在纯浏览器里这个桥不存在，自动变成本地空操作，**同一份代码两端都能跑**。

## 五、服务端：Next.js 错误落盘

桌面端再完整，也只能看到"客户端视角"。用户说"没反应"的另一半答案在服务端：`/api/chat` 是流式接口，错误一旦被 `catch` 住，服务端终端里可能什么都不会留下。

服务端日志我们没有引第三方库——需求很简单（按天写文件、6 天清理、永不抛错），70 行零依赖代码够了，还省一次依赖审计。核心结构：

```ts
// apps/web/src/server/logger.ts（节选）
export const serverLogger = {
  info(...args: unknown[]) {
    console.info("[server]", ...args);
    write("info", args);
  },
  warn(...args: unknown[]) {
    console.warn("[server]", ...args);
    write("warn", args);
  },
  error(...args: unknown[]) {
    console.error("[server]", ...args);
    write("error", args);
  },
};

function write(level: ServerLogLevel, args: unknown[]): void {
  try {
    const dir = resolveServerLogDir(); // 默认 ./logs，可用 KQA_LOG_DIR 覆盖
    fs.mkdirSync(dir, { recursive: true });
    // 每个自然日最多清理一次，避免每次写日志都扫描目录
    const today = serverLogDayStamp();
    if (lastPruneDay !== today) {
      lastPruneDay = today;
      pruneOldServerLogFiles(dir);
    }
    const filePath = resolveServerLogFilePath(dir);
    rotateIfNeeded(filePath); // 单文件超 10MB 轮转
    fs.appendFileSync(filePath, `${formatServerLogLine(level, args)}\n`);
  } catch {
    // 日志写入失败不影响请求处理——这是铁律
  }
}
```

接入 `/api/chat` 只要三处：

```ts
export async function POST(request: Request) {
  try {
    return await handleChatPost(request);
  } catch (error) {
    // 参数校验、数据库、模型配置等任何未处理的服务端错误都落盘
    serverLogger.error("[chat] request failed before streaming:", error);
    throw error;
  }
}

// 流内部
serverLogger.info(`[chat] stream start conversationId=${convId} desktop=${isDesktop}`);
// catch 里
serverLogger.error(`[chat] stream error conversationId=${finalConvId}:`, err);
```

别忘了把 `logs/` 加进 `.gitignore`。

## 六、实战：三分钟定位"发消息没返回"

体系搭好后，回到开头那个凌晨。让用户复现一次，然后两边日志一对：

**场景一：桌面端有 `request start`，服务端什么都没有**

→ 请求根本没出客户端。查代理、查网络、查服务端是否还活着。

**场景二：服务端有 `stream start`，之后长时间没有下文**

→ 生成环节卡住或挂起。等错误出现，`stream error` 会带完整堆栈；一直不出现，就去查模型服务。

**场景三：服务端立刻 `stream error`**

→ 错误堆栈直接躺在当天的 `server-YYYY-MM-DD.log` 里，修复吧。

**场景四：桌面端 `HTTP 500` + 错误体**

→ 服务端在校验阶段就拒绝了，外层兜底日志里有原因。

以前这种故障要靠"在用户电脑上开 DevTools"或者"远程桌面看终端"来猜，现在只需要一句话：**把今天的日志文件发我。**

## 七、总结：这套体系值得抄的四点

1. **按天分文件**——比"一个大文件 + 复杂轮转"更适合人脑排查，清理策略也天然按天对齐
2. **双通道采集**——console 转发兜住"没想到的错误"，IPC 上报覆盖"关键链路结构化记录"
3. **保留 6 天 + 大小上限 + 纯函数清理**——磁盘占用有确定上界，清理逻辑可单测
4. **日志永不抛错**——`write` 全程 try/catch，日志系统没有资格成为新的故障源

最后附上日志位置速查：

- 桌面端（macOS）：`~/Library/Logs/<应用名>/desktop/main-当天日期.log`

- Windows（AppData\Roaming\<应用名>\logs\）
- Linux（~/.config/<应用名>/logs/）
- 服务端：项目根 `logs/server-当天日期.log`
- 实时跟踪：`tail -f <日志文件>`

> 互动话题：你们的项目里，最难排查的一类"无报错故障"是什么？评论区聊聊。
>
> 觉得有用的话，点个"在看"，转发给那个正在远程猜 bug 的同事。

---
