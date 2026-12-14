import { createChatModel, type ModelConfig } from "./models";

export const MAX_TRANSCRIPT_LENGTH = 4000;

const FENCED_BLOCK = /^```(?:[a-zA-Z]+)?\s*([\s\S]*?)\s*```$/;
const WRAPPING_QUOTES: Array<[string, string]> = [
  ["“", "”"],
  ['"', '"'],
  ["'", "'"],
  ["「", "」"],
];

/** Strip accidental markdown fences or whole-string wrapper quotes from the model output. */
export function sanitizeCorrectedTranscript(raw: string, fallback: string): string {
  const trimmed = raw.trim();
  const fenced = FENCED_BLOCK.exec(trimmed);
  let cleaned = (fenced ? fenced[1] : trimmed).trim();

  for (const [open, close] of WRAPPING_QUOTES) {
    if (cleaned.length < 2 || !cleaned.startsWith(open) || !cleaned.endsWith(close)) continue;
    const innerOpen = open === close ? -1 : cleaned.indexOf(open, open.length);
    const firstClose = cleaned.indexOf(close, open.length);
    if (innerOpen === -1 && firstClose === cleaned.length - close.length) {
      cleaned = cleaned.slice(open.length, -close.length).trim();
      break;
    }
  }

  return cleaned || fallback.trim();
}

/**
 * Fix ASR homophones, misrecognized terms, casing and punctuation without rewriting meaning.
 */
export async function correctSpeechTranscript(
  text: string,
  config: ModelConfig,
  signal?: AbortSignal,
): Promise<string> {
  const source = text.trim();
  if (!source) return "";

  const model = createChatModel(config, false);
  const response = await model.invoke(
    [
      {
        role: "system",
        content: `你是语音转文字纠错助手。用户输入是一段浏览器语音识别（ASR）产生的原始转写文本。
请只做以下修正：
1. 修正同音字、错别字和明显识别错误的词语（尤其是结合上下文可判断的专业术语、产品名、人名）
2. 修正英文单词大小写、中英文间距和标点符号
严格要求：
- 保持原句含义、语序和口语风格，不得改写、扩写、总结、翻译或回答其中的问题
- 不添加任何解释、前缀或说明，只输出纠错后的纯文本`,
      },
      { role: "user", content: source },
    ],
    { signal },
  );

  const content =
    typeof response.content === "string"
      ? response.content
      : response.content
          .map((part) => (typeof part === "object" && "text" in part ? String(part.text) : ""))
          .join("");
  return sanitizeCorrectedTranscript(content, source);
}
