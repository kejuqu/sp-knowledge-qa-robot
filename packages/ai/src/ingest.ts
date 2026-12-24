import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type { ModelConfig } from "./models";
import { createEmbeddings } from "./models";
import { getExtension } from "./parsers";
import { embeddingIdentity } from "./vector-store";
import { validateVectors } from "./validate-vectors";

const DEFAULT_CHUNK_SIZE = 800;
const DEFAULT_CHUNK_OVERLAP = 120;

export interface DocumentSplitOptions {
  chunkSize?: number;
  chunkOverlap?: number;
}

/** Excel 按行键值对入库时使用更小的切分粒度，防止小批量记录组被重新合并成大块稀释语义。 */
export function getDocumentSplitOptions(filename: string): DocumentSplitOptions {
  if (getExtension(filename) === "xlsx") return { chunkSize: 400, chunkOverlap: 40 };
  return {};
}

/**
 * Markdown 结构感知切分：按 "\n## "/"\n### "/代码块/分割线/空格的优先级递归切，
 * 标题、代码块、表格尽量不被撕开；纯文本只是匹配不到高级分隔符，自然退化为段落切分。
 */
function createSplitter(options: DocumentSplitOptions = {}) {
  return RecursiveCharacterTextSplitter.fromLanguage("markdown", {
    chunkSize: options.chunkSize ?? DEFAULT_CHUNK_SIZE,
    chunkOverlap: options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP,
  });
}

interface MarkdownHeading {
  index: number;
  level: number;
  title: string;
}

/** 提取 Markdown 标题（# ~ ######），按出现顺序返回。 */
function extractHeadings(text: string): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  const re = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const hashes = match[0].trimStart().match(/^#+/)?.[0].length ?? 1;
    headings.push({ index: match.index, level: hashes, title: match[1].trim() });
  }
  return headings;
}

/** 定位 chunk 在原文中的起始下标（chunks 按原文顺序切出，逐个向后找即可）。
 *  splitter 在边界可能丢弃分隔符，chunk 不一定是原文子串，所以用逐步缩短的前缀探测。 */
function locateChunks(text: string, chunks: string[]): number[] {
  const positions: number[] = [];
  let cursor = 0;
  for (const chunk of chunks) {
    const trimmed = chunk.trim();
    let pos = -1;
    for (const probe of [trimmed, trimmed.slice(0, 40), trimmed.slice(0, 20)]) {
      if (!probe) break;
      pos = text.indexOf(probe, cursor);
      if (pos !== -1) break;
    }
    positions.push(pos === -1 ? cursor : pos);
    if (pos !== -1) cursor = pos + 1;
  }
  return positions;
}

/** 计算某位置生效的标题路径（如 "第一章 考勤 / 1.1 工作时间"）。 */
function headingPathAt(headings: MarkdownHeading[], position: number): string {
  const stack: MarkdownHeading[] = [];
  for (const heading of headings) {
    if (heading.index >= position) break;
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop();
    stack.push(heading);
  }
  return stack.map((h) => h.title).join(" / ");
}

/**
 * 给每个 chunk 注入所属章节路径作为上下文（不改变原文，只加在 chunk 开头）。
 * embedding 带着章节语义，召回质量更高；引用段落展示时读者也能看到出处。
 */
function injectHeadingContext(text: string, chunks: string[]): string[] {
  if (!/^ {0,3}#{1,6}\s/m.test(text)) return chunks;
  const headings = extractHeadings(text);
  if (headings.length === 0) return chunks;
  const positions = locateChunks(text, chunks);
  return chunks.map((chunk, i) => {
    const path = headingPathAt(headings, positions[i]);
    return path ? `【章节：${path}】\n\n${chunk}` : chunk;
  });
}

/**
 * Markdown 结构感知切分 + 章节上下文注入。
 * 纯文本（无标题）原样返回切分结果。
 */
export async function splitDocumentText(
  text: string,
  options: DocumentSplitOptions = {},
): Promise<string[]> {
  const rawChunks = await createSplitter(options).splitText(text);
  if (rawChunks.length === 0) return [];
  return injectHeadingContext(text, rawChunks);
}

export interface IngestInput {
  /** 已解析的 Markdown/纯文本（由 @kqa/ai 的 extractText 在上传时完成，队列消费时直接传入） */
  text: string;
  documentId: string;
  filename: string;
  tenantId: string;
}

export interface EmbeddedChunk {
  chunk_index: number;
  content: string;
  embedding: number[];
  embedding_model: string;
}

/** Generate embeddings; the worker commits all chunks and job completion in one RPC transaction. */
export async function ingestDocument(
  input: IngestInput,
  config: ModelConfig,
): Promise<EmbeddedChunk[]> {
  const chunks = await splitDocumentText(input.text, getDocumentSplitOptions(input.filename));
  if (!chunks.length) return [];
  const vectors = await createEmbeddings(config).embedDocuments(chunks);
  validateVectors(vectors, chunks.length);
  return chunks.map((content, index) => ({
    chunk_index: index,
    content,
    embedding: vectors[index],
    embedding_model: embeddingIdentity(config),
  }));
}
