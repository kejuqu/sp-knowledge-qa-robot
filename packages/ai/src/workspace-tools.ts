import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";

export const CLIENT_TOOL_NAMES = [
  "list_workspaces",
  "sync_documents",
  "export_workspace_document",
  "open_workspace_location",
  "send_conversation_summary",
] as const;

/** 邮件相关工具：仅本地环境（配置了 SMTP）才下发给模型。 */
export const EMAIL_TOOL_NAMES = ["find_team_user", "send_conversation_summary"] as const;

export interface TeamUserMatch {
  id: string;
  name: string;
  email: string;
}

export type ClientToolName = (typeof CLIENT_TOOL_NAMES)[number];
export type WorkspaceToolName = ClientToolName | "search_knowledge_base" | "find_team_user";

export const WORKSPACE_TOOL_DEFINITIONS: ReadonlyArray<{
  name: WorkspaceToolName;
  description: string;
  parameters: Record<string, unknown>;
}> = [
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
  {
    name: "list_workspaces",
    description: "列出用户已配置的本地工作目录，返回目录 ID、名称、路径和最近同步时间。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "sync_documents",
    description:
      "将知识库文档同步到指定本地工作目录。省略 documentIds 时全量同步；传入时仅同步选中文档。",
    parameters: {
      type: "object",
      properties: {
        workspaceId: { type: "string", description: "目标工作目录 ID" },
        documentIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 100,
          description: "可选的待同步文档 ID 列表；省略表示全量同步",
        },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "export_workspace_document",
    description: "把整个会话或模型整理稿导出为文档并保存到指定本地工作目录。",
    parameters: {
      type: "object",
      properties: {
        workspaceId: { type: "string", description: "目标工作目录 ID" },
        format: {
          type: "string",
          enum: ["docx", "pdf", "md", "txt", "html", "xlsx"],
          description: "导出文件格式",
        },
        fileName: { type: "string", description: "导出文件名" },
        title: { type: "string", description: "文档标题" },
        scope: {
          type: "string",
          enum: ["conversation", "summary"],
          description: "conversation 导出整个会话；summary 导出整理稿",
        },
        content: {
          type: "string",
          maxLength: 30000,
          description: "scope 为 summary 时必填的 Markdown 整理稿正文，最多 30000 字符",
        },
        includeCitations: { type: "boolean", description: "是否在导出文档中附上引用资料" },
      },
      required: ["workspaceId", "format", "fileName", "title", "scope"],
      additionalProperties: false,
    },
  },
  {
    name: "open_workspace_location",
    description: "打开指定工作目录的根目录、知识库目录或聊天导出目录，也可打开指定导出文件。",
    parameters: {
      type: "object",
      properties: {
        workspaceId: { type: "string", description: "目标工作目录 ID" },
        target: {
          type: "string",
          enum: ["root", "knowledge-base", "chat-exports"],
          description: "要打开的位置",
        },
        fileName: { type: "string", description: "可选的聊天导出文件名" },
      },
      required: ["workspaceId", "target"],
      additionalProperties: false,
    },
  },
  {
    name: "find_team_user",
    description:
      "在当前团队内按姓名查找成员，返回匹配用户的 ID、姓名和邮箱。用户要求把对话总结发给某成员时先调用；无匹配或多人匹配时仍继续后续发送流程。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要查找的成员姓名或姓名片段" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "send_conversation_summary",
    description:
      "把对话总结通过邮件发送给指定用户。由客户端执行：默认弹出确认框供用户核对或编辑收件人、主题和正文；仅当用户明确要求直接发送时才置 direct。",
    parameters: {
      type: "object",
      properties: {
        toName: { type: "string", description: "收件人姓名（展示用）" },
        toEmail: { type: "string", description: "收件人邮箱；查不到用户时省略，由用户在确认框手填" },
        subject: { type: "string", description: "邮件主题" },
        content: {
          type: "string",
          maxLength: 30000,
          description: "对话总结正文，最多 30000 字符",
        },
        direct: {
          type: "boolean",
          description: "仅在用户明确要求直接发送（如说“直接发送/不用确认”）时才为 true",
        },
      },
      required: ["subject", "content"],
      additionalProperties: false,
    },
  },
];

/** 转成 OpenAI 工具协议要求的 { type: "function", function: {...} } 结构。 */
export function toOpenAIToolDefinitions(options?: {
  includeEmailTools?: boolean;
}): Array<{
  type: "function";
  function: {
    name: WorkspaceToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}> {
  const emailNameSet = new Set<string>(EMAIL_TOOL_NAMES);
  return WORKSPACE_TOOL_DEFINITIONS.filter(
    (definition) => options?.includeEmailTools === true || !emailNameSet.has(definition.name),
  ).map((definition) => ({
    type: "function",
    function: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
  }));
}

export interface ToolCallRecord {
  id: string;
  name: WorkspaceToolName;
  args: Record<string, unknown>;
}

export type ToolLoopMessage =
  | { role: "assistant"; content: string; toolCalls: ToolCallRecord[] }
  | { role: "tool"; toolCallId: string; name: WorkspaceToolName; content: string };

const WORKSPACE_TOOL_NAME_SET = new Set<string>([
  "search_knowledge_base",
  "find_team_user",
  ...CLIENT_TOOL_NAMES,
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertWorkspaceToolName(value: unknown): asserts value is WorkspaceToolName {
  if (typeof value !== "string" || !WORKSPACE_TOOL_NAME_SET.has(value)) {
    throw new Error(`未知的工作空间工具：${String(value)}`);
  }
}

type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  enum?: unknown[];
  maxLength?: number;
  maxItems?: number;
};

function validateJsonSchema(value: unknown, schema: JsonSchema, path: string): string | null {
  if (schema.enum && !schema.enum.includes(value)) {
    return `参数 ${path} 的值无效，允许值：${schema.enum.join("、")}`;
  }

  switch (schema.type) {
    case "string":
      if (typeof value !== "string") return `参数 ${path} 必须是字符串`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return `参数 ${path} 不能超过 ${schema.maxLength} 字符`;
      }
      return null;
    case "boolean":
      return typeof value === "boolean" ? null : `参数 ${path} 必须是布尔值`;
    case "array": {
      if (!Array.isArray(value)) return `参数 ${path} 必须是数组`;
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        return `参数 ${path} 最多包含 ${schema.maxItems} 项`;
      }
      if (schema.items) {
        for (let index = 0; index < value.length; index += 1) {
          const error = validateJsonSchema(value[index], schema.items, `${path}[${index}]`);
          if (error) return error;
        }
      }
      return null;
    }
    case "object": {
      if (!isRecord(value)) return `参数 ${path} 必须是对象`;
      const properties = schema.properties ?? {};
      for (const required of schema.required ?? []) {
        if (!(required in value)) return `缺少必填参数 ${required}`;
      }
      for (const [key, nestedValue] of Object.entries(value)) {
        const nestedSchema = properties[key];
        if (!nestedSchema) {
          if (schema.additionalProperties === false) return `包含未知参数 ${key}`;
          continue;
        }
        const error = validateJsonSchema(nestedValue, nestedSchema, key);
        if (error) return error;
      }
      return null;
    }
    default:
      return null;
  }
}

/** Validate the JSON Schema subset used by the workspace tool definitions. */
export function validateWorkspaceToolArgs(
  name: WorkspaceToolName,
  args: Record<string, unknown>,
): string | null {
  const definition = WORKSPACE_TOOL_DEFINITIONS.find((item) => item.name === name);
  if (!definition) return `未知或不支持的工具：${name}`;
  return validateJsonSchema(args, definition.parameters as JsonSchema, name);
}

export function parseToolLoopMessages(value: unknown): ToolLoopMessage[] {
  if (!Array.isArray(value)) throw new Error("turnMessages 必须是数组");
  if (value.length > 20) throw new Error("turnMessages 最多包含 20 条消息");

  const messages = value.map((item): ToolLoopMessage => {
    if (!isRecord(item)) throw new Error("turnMessages 包含无效消息");

    if (item.role === "assistant") {
      if (typeof item.content !== "string" || !Array.isArray(item.toolCalls)) {
        throw new Error("assistant 工具消息格式无效");
      }
      const toolCalls = item.toolCalls.map((call): ToolCallRecord => {
        if (!isRecord(call) || typeof call.id !== "string" || !isRecord(call.args)) {
          throw new Error("assistant 工具调用格式无效");
        }
        assertWorkspaceToolName(call.name);
        return { id: call.id, name: call.name, args: call.args };
      });
      return { role: "assistant", content: item.content, toolCalls };
    }

    if (item.role === "tool") {
      if (typeof item.toolCallId !== "string" || typeof item.content !== "string") {
        throw new Error("tool 工具结果格式无效");
      }
      assertWorkspaceToolName(item.name);
      if (item.content.length > 50_000) throw new Error("单条工具结果不能超过 50000 字符");
      return {
        role: "tool",
        toolCallId: item.toolCallId,
        name: item.name,
        content: item.content,
      };
    }

    throw new Error(`不允许的消息角色：${String(item.role)}`);
  });

  let pendingToolCalls = new Map<string, WorkspaceToolName>();
  for (const message of messages) {
    if (message.role === "assistant") {
      if (pendingToolCalls.size) throw new Error("上一条 assistant 工具调用缺少匹配结果");
      if (!message.toolCalls.length) throw new Error("assistant 工具调用列表不能为空");
      const callIds = new Set<string>();
      for (const call of message.toolCalls) {
        if (callIds.has(call.id)) throw new Error(`重复的 toolCallId：${call.id}`);
        callIds.add(call.id);
      }
      pendingToolCalls = new Map(message.toolCalls.map((call) => [call.id, call.name]));
      continue;
    }

    const expectedName = pendingToolCalls.get(message.toolCallId);
    if (!expectedName || expectedName !== message.name) {
      throw new Error(`工具结果与最近的 assistant 调用不匹配：${message.toolCallId}`);
    }
    pendingToolCalls.delete(message.toolCallId);
  }
  if (pendingToolCalls.size) throw new Error("assistant 工具调用缺少匹配结果");

  return messages;
}

export function toLangChainMessages(items: ToolLoopMessage[]): BaseMessage[] {
  return items.map((item) => {
    if (item.role === "assistant") {
      return new AIMessage({
        content: item.content,
        tool_calls: item.toolCalls.map((call) => ({ ...call, type: "tool_call" })),
      });
    }
    return new ToolMessage({
      content: item.content,
      tool_call_id: item.toolCallId,
      name: item.name,
    });
  });
}
