import { createChatModel, type ModelConfig } from "./models";

export const CHAT_EXPORT_FORMATS = ["docx", "pdf", "md", "txt", "html", "xlsx"] as const;

export type ChatExportFormat = (typeof CHAT_EXPORT_FORMATS)[number];

const EXPORT_KEYWORD_PATTERN =
  /导出|保存到工作空间|写入工作空间|存到工作空间|export|save to workspace/i;

/** Fast zero-cost gate so normal Q&A never pays an extra LLM round-trip. */
export function mayRequestChatExport(message: string): boolean {
  return EXPORT_KEYWORD_PATTERN.test(message);
}

export async function detectChatExportIntent(
  message: string,
  config: ModelConfig,
  signal?: AbortSignal,
): Promise<{ wantsExport: boolean; format: ChatExportFormat; title?: string }> {
  const model = createChatModel(config, false).withStructuredOutput<{
    wantsExport: boolean;
    format?: string;
    title?: string;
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
          "判断用户是否希望把当前对话内容导出或保存到本地工作空间（例如“导出为Word”“把刚才的聊天存到工作空间”）。如果用户只是询问如何导出报表、如何导出文件等知识库问题，或只是提到导出二字但并非要求导出当前对话，wantsExport 必须为 false。无法判断格式时使用 docx。",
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
  };
}
