import ExcelJS from "exceljs";

/** 单个表格记录组的目标字符上限：小批量分组避免整表一个向量导致单行实体语义被稀释 */
const RECORD_GROUP_LIMIT = 300;
const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_EXPANDED_BYTES = 50 * 1024 * 1024;

const QUESTION_HEADERS = new Set(["question", "问题", "提问"]);
const ANSWER_HEADERS = new Set(["answer", "答案", "回答"]);

/** 限制解压规模，避免 zip bomb 撑爆解析进程内存。 */
function checkArchive(bytes: Uint8Array): void {
  const buffer = Buffer.from(bytes);
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (
      buffer.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + buffer.readUInt16LE(i + 20) === buffer.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0 || buffer.readUInt32LE(end + 4) !== 0) throw new Error("无效的 XLSX 文件");
  const count = buffer.readUInt16LE(end + 10);
  if (count > MAX_ARCHIVE_ENTRIES || buffer.readUInt16LE(end + 8) !== count)
    throw new Error("Excel 文件过于复杂");
  let pos = buffer.readUInt32LE(end + 16);
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || buffer.readUInt32LE(pos) !== 0x02014b50)
      throw new Error("无效的 XLSX 文件");
    expanded += buffer.readUInt32LE(pos + 24);
    if (expanded > MAX_EXPANDED_BYTES) throw new Error("Excel 解压后体积过大");
    pos +=
      46 +
      buffer.readUInt16LE(pos + 28) +
      buffer.readUInt16LE(pos + 30) +
      buffer.readUInt16LE(pos + 32);
  }
  if (pos !== end) throw new Error("无效的 XLSX 文件");
}

function cellText(cell: ExcelJS.Cell): string {
  // cell.text 会统一处理富文本、公式结果、日期与合并单元格主值
  return cell.text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeHeader(text: string): string {
  return text.trim().toLowerCase();
}

function findColumn(headers: string[], candidates: Set<string>): number {
  return headers.findIndex((h) => candidates.has(normalizeHeader(h)));
}

/**
 * 将多行多列表格转成「列名：值」记录并按小批量分组。
 * 每行显式绑定列名与单元格值，比纯 Markdown 表格行的语义检索命中率高得多；
 * 空单元格省略字段，空行整行跳过。
 */
function renderRecordGroups(headers: string[], rows: string[][]): string {
  const blocks: string[] = [];
  let current: string[] = [];

  const flush = () => {
    if (current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
  };

  for (const row of rows) {
    const fields: string[] = [];
    for (let i = 0; i < headers.length; i++) {
      const value = row[i] ?? "";
      if (!value) continue;
      fields.push(`${headers[i] || `列${i + 1}`}：${value}`);
    }
    if (fields.length === 0) continue;
    const line = fields.join("；");
    if (current.length > 0 && [...current, line].join("\n").length > RECORD_GROUP_LIMIT) {
      flush();
    }
    current.push(line);
  }
  flush();
  return blocks.join("\n\n");
}

/** 将 Question/Answer（或 问题/答案）列转成逐条问答文本块，提升语义检索命中率。 */
function renderQaPairs(
  headers: string[],
  rows: string[][],
  questionIndex: number,
  answerIndex: number,
): string {
  const pairs: string[] = [];
  for (const row of rows) {
    const question = row[questionIndex] ?? "";
    if (!question) continue;
    const answer = row[answerIndex] ?? "";
    pairs.push(`问题：${question}\n答案：${answer}`);
  }
  return pairs.join("\n\n");
}

/** 校验压缩包并加载未加密的 .xlsx 工作簿（知识库入库与源文件预览共用）。 */
export async function loadExcelWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  checkArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer,
    );
  } catch {
    throw new Error("无法读取 Excel，请使用未加密的 .xlsx 文件");
  }
  return workbook;
}

/**
 * Excel (.xlsx) -> Markdown。
 * 每个非空 Sheet 生成 `## Sheet名` 标题；Q&A 列输出问答块，其余输出带表头的 Markdown 表格。
 */
export async function excelToMarkdown(buffer: Buffer): Promise<string> {
  const workbook = await loadExcelWorkbook(buffer);

  const sections: string[] = [];
  for (const sheet of workbook.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;

    const grid: string[][] = [];
    let width = 0;
    sheet.eachRow((row) => {
      const values: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber <= sheet.columnCount) values[colNumber - 1] = cellText(cell);
      });
      while (values.length > 0 && !values[values.length - 1]) values.pop();
      if (values.length > width) width = values.length;
      grid.push(values);
    });
    if (grid.length === 0 || width === 0) continue;

    const rows = grid.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
    const headers = rows[0]!;
    const dataRows = rows.slice(1);
    const questionIndex = findColumn(headers, QUESTION_HEADERS);
    const answerIndex = findColumn(headers, ANSWER_HEADERS);
    const body =
      questionIndex >= 0 && answerIndex >= 0 && questionIndex !== answerIndex
        ? renderQaPairs(headers, dataRows, questionIndex, answerIndex)
        : renderRecordGroups(headers, dataRows);
    if (body) sections.push(`## ${sheet.name.trim() || "Sheet"}\n\n${body}`);
  }
  return sections.join("\n\n");
}
