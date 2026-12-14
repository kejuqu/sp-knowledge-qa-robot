import { createChatModel, type ModelConfig } from "./models";

export const CHAT_EXPORT_FORMATS = ["docx", "pdf", "md", "txt", "html", "xlsx"] as const;

export type ChatExportFormat = (typeof CHAT_EXPORT_FORMATS)[number];

const EXPORT_KEYWORD_PATTERN =
  /导出|存(?:入)?(?:到)?工作空间|保存(?:到)?工作空间|写入工作空间|export|save to workspace/i;

/** Fast zero-cost gate so normal Q&A never pays an extra LLM round-trip. */
export function mayRequestChatExport(message: string): boolean {
  return EXPORT_KEYWORD_PATTERN.test(message);
}

export interface ChatExportIntent {
  wantsExport: boolean;
  format: ChatExportFormat;
  title?: string;
  /** Non-empty when the user asks the model to reorganize/summarize the chat (e.g. "总结成 QA 形式"). */
  instruction?: string;
}

export async function detectChatExportIntent(
  message: string,
  config: ModelConfig,
  signal?: AbortSignal,
): Promise<ChatExportIntent> {
  const model = createChatModel(config, false).withStructuredOutput<{
    wantsExport: boolean;
    format?: string;
    title?: string;
    instruction?: string;
  }>(
    {
      title: "ChatExportIntent",
      type: "object",
      properties: {
        wantsExport: {
          type: "boolean",
          description: "用户是否想把当前聊天会话的内容导出/保存到本地工作空间",
        },
        format: {
          type: "string",
          enum: [...CHAT_EXPORT_FORMATS],
          description: "目标文件格式；用户未明确指定时为 docx",
        },
        title: {
          type: "string",
          description: "导出文档的简短中文标题（不超过 30 字）",
        },
        instruction: {
          type: "string",
          description:
            "若用户要求对聊天内容进行总结、改写或整理（例如“总结成QA形式”“整理成会议纪要”），提取该整理要求；若只是原样导出对话则省略此字段",
        },
      },
      required: ["wantsExport"],
      additionalProperties: false,
    },
    { method: "jsonMode", name: "chat_export_intent" },
  );

  const result = await model.invoke(
    [
      {
        role: "system",
        content:
          "判断用户是否希望把当前对话内容导出或保存到本地工作空间（例如“导出为Word”“把聊天总结成QA形式存到工作空间”）。如果用户只是询问如何导出报表、如何导出文件等知识库问题，或只是提到导出二字但并非要求导出当前对话，wantsExport 必须为 false。无法判断格式时使用 docx。",
      },
      { role: "user", content: message },
    ],
    { signal },
  );

  const format = CHAT_EXPORT_FORMATS.includes(result?.format as ChatExportFormat)
    ? (result.format as ChatExportFormat)
    : "docx";
  return {
    wantsExport: result?.wantsExport === true,
    format,
    title: typeof result?.title === "string" ? result.title.slice(0, 60) : undefined,
    instruction:
      typeof result?.instruction === "string" && result.instruction.trim()
        ? result.instruction.trim().slice(0, 500)
        : undefined,
  };
}

/** Stream a Markdown document drafted from the conversation according to the user's instruction. */
export async function streamChatExportDraft(options: {
  messages: Array<{ role: string; content: string }>;
  instruction: string;
  title?: string;
  config: ModelConfig;
  signal?: AbortSignal;
}): Promise<AsyncIterable<string>> {
  const { messages, instruction, title, config, signal } = options;
  const transcript = messages
    .map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content}`)
    .join("\n\n");

  const model = createChatModel(config, true);
  const stream = await model.stream(
    [
      {
        role: "system",
        content: `你是文档整理助手。根据用户的整理要求，把提供的问答记录整理成一份结构清晰、排版美观的 Markdown 文档。
要求：
1. 直接输出 Markdown 正文，以一级标题开头，不要输出 JSON 或多余解释
2. 严格保留对话中的事实、数据与结论，不得编造不存在的信息
3. 如果用户要求 QA / 问答形式，每个问题使用“## Q1：问题”，回答紧跟其后以“**A：**”开头
4. 文档语言与用户对话保持一致（默认中文）`,
      },
      {
        role: "user",
        content: `整理要求：${instruction}\n${title ? `建议标题：${title}\n` : ""}\n问答记录：\n${transcript}`,
      },
    ],
    { signal },
  );

  return (async function* () {
    for await (const chunk of stream) {
      const text = typeof chunk.content === "string" ? chunk.content : "";
      if (text) yield text;
    }
  })();
}
