/**
 * LLM 调用错误标记。
 *
 * 模型提供商的调用点（stream/invoke/迭代）把任意原始错误包装成 LlmApiError，
 * 上层据此映射为结构化的 LLM_API_ERROR（code/title/description），
 * 与数据库、检索等后端错误区分开，方便排查跟踪。
 */

export class LlmApiError extends Error {
  readonly cause: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "LlmApiError";
    this.cause = options?.cause;
  }
}

export function isLlmApiError(error: unknown): error is LlmApiError {
  return error instanceof LlmApiError;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** 包装模型调用错误；中止错误与原 LlmApiError 原样透传，避免层层嵌套。 */
export function toLlmApiError(error: unknown): unknown {
  if (isLlmApiError(error) || isAbortError(error)) return error;
  return new LlmApiError("LLM 调用失败", { cause: error });
}

/** 包装流式响应的迭代过程：迭代期抛出的提供商错误同样归为 LLM 错误。 */
export async function* asLlmStream<T>(stream: AsyncIterable<T>): AsyncIterable<T> {
  try {
    for await (const chunk of stream) yield chunk;
  } catch (error) {
    throw toLlmApiError(error);
  }
}

/**
 * 给排查用的错误描述：沿 cause 链收集每一层的具体信息（如
 * "Connection error. ← fetch failed ← connect ECONNREFUSED 127.0.0.1:11434"），
 * 避免只拿到外层的笼统报错。
 */
export function describeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  while (current instanceof Error && parts.length < 5) {
    if (current.message && !parts.includes(current.message)) parts.push(current.message);
    current = current.cause;
  }
  if (parts.length === 0) return String(error);
  return parts.join(" ← ");
}
