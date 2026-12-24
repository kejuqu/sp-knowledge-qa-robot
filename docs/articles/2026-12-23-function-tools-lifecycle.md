# 一个 Function Tool 的旅程：从新建、被模型命中，到真正执行

> 大模型本身只会"说话"。让它查数据库、读本地文件、导出文档，靠的是 Function Calling——把工具的"说明书"交给模型，由模型决定什么时候用、用什么参数，再由程序真正执行。
>
> 这篇文章以我们项目里一个真实生产 bug 为主线，拆解一个工具从**新建 → 命中 → 执行**的完整生命周期，以及每个环节容易踩的坑。

## 引子：一个只返回了 ID 的故障

某天桌面端用户反馈：发送问题后，AI 回答区一片空白，网络面板里 `/api/chat` 的响应体只有一个 JSON：

```json
{"conversationId":"2ff62a87-...","userMessageId":"751edadc-..."}
```

会话创建了，用户消息入库了，但答案永远不来。服务端日志给出了真相：

```
[chat] stream error: Error: 500 Failed to parse tools: Unsupported tool type:
{"type":"","function":{"name":"","parameters":{"type":"","properties":null}}}
```

模型服务商收到了 5 个**字段全空**的工具定义，直接拒绝解析。而这一切的根因，藏在"新建工具"的第一步里。

## 第一站：新建——工具的本质是一份"说明书"

在这个系统里，工具不是代码接口，而是一段声明式的 JSON Schema：

```ts
export const WORKSPACE_TOOL_DEFINITIONS = [
  {
    name: "search_knowledge_base",
    description: "检索云端企业知识库，返回相关片段、文档 ID 与引用信息。需要资料依据时先调用。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "用于检索知识库的具体问题或关键词" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  // list_workspaces / sync_documents / export_workspace_document / open_workspace_location ...
];
```

三个字段各司其职：

- **name**：模型的"函数名"，稳定、动词开头；
- **description**：**这是命中率的关键**。模型靠它判断"该不该用这个英雄"，写模糊等于让模型瞎猜；
- **parameters**：JSON Schema，既约束模型的参数生成，也用于执行前的服务端校验。

项目里有 5 个工具，按执行方分成两类：

| 工具 | 执行方 | 为什么 |
| --- | --- | --- |
| `search_knowledge_base` | 服务端 | 要访问云端向量数据库，密钥不能下发给客户端 |
| `list_workspaces`、`sync_documents` 等 4 个 | 客户端（桌面 Electron）| 操作的是用户本地文件系统，服务端够不着 |

"谁执行"这个设计决策，直接决定了后面整个执行链路的形状。

### 坑 1：格式差一层，全线崩盘

工具定义写好了，接下来要交给模型。OpenAI 协议要求的结构是：

```json
{ "type": "function", "function": { "name": "...", "description": "...", "parameters": { ... } } }
```

我们最初直接把自定义结构的 `{name, description, parameters}` 数组传给了 LangChain 的 `bindTools()`。直觉上"它应该能帮我转换"，但实际上 LangChain 的转换逻辑只认 StructuredTool 实例，**纯对象会被原样透传**。于是请求体里的 tools 没有 `type: "function"` 包装，模型服务商解析出一堆空字段，甩回一个 500——就是开头那个故障。

修复只有一行核心逻辑：

```ts
export function toOpenAIToolDefinitions() {
  return WORKSPACE_TOOL_DEFINITIONS.map((d) => ({
    type: "function",
    function: { name: d.name, description: d.description, parameters: d.parameters },
  }));
}
```

**教训：协议边界处不要假设框架会兜底。** 工具定义从业务代码跨到模型协议的那一刻，格式必须显式、可测试。

## 第二站：命中——模型说"我要用这个"

工具绑定后，每一轮对话模型都在"说话"和"调用工具"之间做选择。命中环节要解决三个问题：**模型怎么告诉我们、参数坏了怎么办、幻觉怎么防**。

### 流式输出的拼装

桌面端用流式响应降低首字延迟。SSE  chunk 里的工具调用是碎的：

```ts
// 第 1 个 chunk
{ tool_call_chunks: [{ id: "call_1", name: "search_knowledge_base", args: '{"que' }] }
// 第 2 个 chunk
{ tool_call_chunks: [{ args: 'ry":"报销制度"}' }] }
```

LangChain 的 `AIMessageChunk.concat()` 会把它们拼成完整的 `tool_calls`。但总有 provider 不按套路出牌，返回解析不了 JSON 的畸形参数。代码里做了三层兜底：

```ts
function collectPendingToolCalls(message: AIMessageChunk, round: number) {
  // 1. 正常解析出的 tool_calls
  // 2. invalid_tool_calls：模型给了名字但参数不是合法 JSON
  // 3. chunks 兜底：按 index/id 分组手动拼接参数片段
}
```

### 幻觉防护：未知工具名也要"接住"

模型偶尔会"发明"一个不存在的工具（比如 `delete_files`）。如果直接抛异常，整个对话就崩了。正确姿势是**把它当作一次正常的工具执行失败**，回传一条错误 ToolMessage 让模型自我纠正：

```ts
appendToolResult(call, JSON.stringify({ ok: false, error: `未知或不支持的工具：${call.name}` }), "error");
```

模型下一轮就会改用合法工具或直接用文字回答。同理，参数 JSON  malformed、缺少必填字段，都在这一轮被转换成结构化的错误结果，而不是异常。

### 执行前的 JSON Schema 校验

模型给的参数只是"建议"。真正执行前，要用定义里的 Schema 再校验一遍（`validateWorkspaceToolArgs`）：类型、必填、枚举、长度上限全查。校验失败的调用同样回传错误结果，进入纠正循环。

**教训：把模型当作一个能力很强但会口误的队友。** 它的每次输出都要经过"解析兜底 → Schema 校验"两道闸，错误以数据形式回流给模型，而不是以异常中断流程。

## 第三站：执行——服务端直接干，客户端要"暂停-续跑"

命中之后进入执行。两类工具走了完全不同的路。

### 服务端工具：同步执行，结果就地回流

`search_knowledge_base` 在请求线程里直接执行：

```ts
yield { type: "tool_step", name: "search_knowledge_base", status: "running" };
const result = await searchKnowledge(query);
appendToolResult(call, JSON.stringify({ context: result.context, citations: result.citations }));
yield { type: "tool_step", name: "search_knowledge_base", status: "done", summary: `检索到 ${result.citations.length} 条引用` };
```

`tool_step` 事件让前端能渲染"正在检索知识库…"这样的进度条——**Agent 的体感很大程度取决于这些中间状态是否透明**。

### 客户端工具：一次跨越进程边界的接力

本地工具服务端执行不了，链路变成一场接力赛：

1. 模型请求调用 `list_workspaces`，服务端**暂停生成**，把调用意图通过 NDJSON 流下发：

```json
{"type":"client_tool_call","toolCallId":"call_2","name":"list_workspaces","args":{},"turnMessages":[...]}
```

2. 桌面端（Electron）收到后真正执行本地逻辑；
3. 把结果作为 `turnMessages`（assistant 调用 + tool 结果）随新请求**续跑**：

```json
{ "conversationId": "...", "client": "desktop", "resume": { "turnMessages": [ ... ] } }
```

`turnMessages` 就是这场接力的接力棒——它完整记录了"模型说过什么、工具答了什么"，服务端据此重建 LangChain 消息序列，模型从断点继续推理。

这里有三个工程细节值得抄作业：

- **续跑白名单校验**：`parseToolLoopMessages` 对 turnMessages 做严格校验——角色只允许 assistant/tool、工具名必须在白名单、调用与结果必须配对、单条结果限长 50000 字符。客户端上传的状态绝不能全信；
- **最多 6 轮的护栏**：`maxRounds` 防止模型陷入调用死循环；
- **引用去重与恢复**：检索到的 citations 按 `文档ID:分片序号` 去重；续跑时还能从历史 tool 结果里恢复引用，保证回答下方的资料卡片不丢。

### 承载一切的是一条 NDJSON 流

整个对话只有一种传输形态：首行是 meta（会话 ID、消息 ID），之后每行一个事件：

```
{"conversationId":"...","userMessageId":"..."}\n
{"type":"tool_step","name":"search_knowledge_base","status":"running"}\n
{"type":"delta","content":"根据"}\n
{"type":"client_tool_call",...}\n   ← 到这里中断，等客户端续跑
```

比 SSE 更朴素，无需特殊解析器，浏览器 `fetch` + `TextDecoder` 逐行切即可；错误也只是一行 `{"type":"error","message":"..."}`，客户端统一处理。

## 回程：一次故障教给我们的三件事

回到开头那个空白回答。事后复盘，这次故障的链条是：工具定义格式错 → 服务商 500 → 服务端 catch 后写入错误事件 → 前端显示"生成回答失败"。每一个环节都在正常工作，唯独**工具发出的那一刻就注定失败**。值得记住的是：

1. **协议边界要显式**。`{name, description, parameters}` 到 `{type:"function", function:{...}}` 只差一层包装，但框架不会替你补。现在这段转换有了专属单元测试，断言 `bindTools` 收到的就是 OpenAI 协议格式——当年如果有这个测试，故障根本不会上线。
2. **Mock 会吞掉真实集成错误**。测试里的 FakeToolModel 对 `bindTools` 的入参来者不拒，导致"格式"这个关键契约无人看守。涉及外部协议的断言，要穿透 mock 验证请求形状。
3. **日志是排查流式故障的唯一抓手**。流式响应一旦开始，HTTP 状态码永远是 200，错误只能藏在事件里。按天分文件的服务端日志 + 桌面端日志互相对时间线，让"发送后没有返回"这类黑盒问题有了可观测性。

## 结语

Function Calling 的魅力在于：模型负责"决策"，程序负责"执行"，两者通过一份 JSON Schema 说明书对齐。但把这条链路做扎实，靠的不是模型的聪明，而是工程上的层层设防——协议格式显式、参数双重校验、未知调用容错、客户端状态白名单、轮次护栏。

工具会被命中多少次取决于 description 写得好不好，而工具系统可不可靠，取决于这些你看不见的细节。

---

*本文基于一个真实的企业知识库 + 桌面端 Agent 项目实践整理，文中的故障与代码细节均来自一线排查记录。*
