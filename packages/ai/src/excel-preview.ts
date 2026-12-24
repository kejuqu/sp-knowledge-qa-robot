import ExcelJS from "exceljs";
import { loadExcelWorkbook } from "./excel-parser";
import { renderSafePreviewHtml } from "./docx-preview";

const MAX_PREVIEW_COLUMNS = 100;
const MAX_PREVIEW_ROWS = 2000;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function columnIndexFromLetters(letters: string): number {
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + (char.charCodeAt(0) - 64);
  return index;
}

/** 把 Excel 的 A1 合并区域（如 "B2:D4"）转成单元格 rowspan/colspan 与被覆盖坐标。 */
function collectMergedCells(merges: readonly string[]): {
  spans: Map<string, { rowspan: number; colspan: number }>;
  covered: Set<string>;
} {
  const spans = new Map<string, { rowspan: number; colspan: number }>();
  const covered = new Set<string>();
  for (const range of merges) {
    const match = /^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/.exec(range);
    if (!match) continue;
    const startCol = columnIndexFromLetters(match[1]!);
    const startRow = Number(match[2]);
    const endCol = columnIndexFromLetters(match[3]!);
    const endRow = Number(match[4]);
    if (endRow < startRow || endCol < startCol) continue;
    const rowspan = endRow - startRow + 1;
    const colspan = endCol - startCol + 1;
    if (rowspan > 1 || colspan > 1) spans.set(`${startRow}:${startCol}`, { rowspan, colspan });
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        if (r !== startRow || c !== startCol) covered.add(`${r}:${c}`);
      }
    }
  }
  return { spans, covered };
}

function rgbColor(color?: Partial<ExcelJS.Color>): string | null {
  if (!color?.argb || !/^[\da-fA-F]{8}$/.test(color.argb)) return null;
  return `#${color.argb.slice(2).toLowerCase()}`;
}

/** 只提取白名单内的基础排版样式，最终还会经过 sanitize-html 的 allowedStyles 二次过滤。 */
function cellStyleAttributes(cell: ExcelJS.Cell): string {
  const rules: string[] = [];
  if (cell.style.font?.bold) rules.push("font-weight:bold");
  if (cell.style.fill?.type === "pattern" && cell.style.fill.pattern === "solid") {
    const bg = rgbColor(cell.style.fill.fgColor);
    if (bg && bg !== "#ffffff") rules.push(`background-color:${bg}`);
  }
  const textColor = rgbColor(cell.style.font?.color);
  if (textColor && textColor !== "#000000") rules.push(`color:${textColor}`);
  const horizontal = cell.style.alignment?.horizontal;
  if (horizontal === "left" || horizontal === "center" || horizontal === "right")
    rules.push(`text-align:${horizontal}`);
  const vertical = cell.style.alignment?.vertical;
  if (vertical === "top" || vertical === "middle" || vertical === "bottom")
    rules.push(`vertical-align:${vertical}`);
  return rules.length ? ` style="${rules.join(";")}"` : "";
}

function cellHtml(cell: ExcelJS.Cell): string {
  return escapeHtml(cell.text).replace(/\r?\n/g, "<br>");
}

/**
 * Excel (.xlsx) -> 沙箱预览 HTML。
 * 每个可见 Sheet 渲染为带标题的表格，保留列宽、合并单元格与安全的基础排版样式；
 * 图片、公式脚本、外部链接均不输出，最终复用 renderSafePreviewHtml 做白名单消毒与 CSP 注入。
 */
export async function renderExcelPreviewHtml(buffer: Buffer): Promise<string> {
  const workbook = await loadExcelWorkbook(buffer);
  const sections: string[] = [];

  for (const sheet of workbook.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    const { spans, covered } = collectMergedCells(sheet.model.merges ?? []);
    const rowNumbers: number[] = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber <= MAX_PREVIEW_ROWS) rowNumbers.push(rowNumber);
    });
    if (rowNumbers.length === 0) continue;

    let maxCol = 0;
    for (const rowNumber of rowNumbers) {
      const row = sheet.getRow(rowNumber);
      const limit = Math.min(sheet.columnCount, MAX_PREVIEW_COLUMNS);
      for (let col = 1; col <= limit; col++) {
        if (cellTextOf(row.getCell(col))) maxCol = Math.max(maxCol, col);
      }
    }
    if (maxCol === 0) continue;

    const colgroup: string[] = [];
    for (let col = 1; col <= maxCol; col++) {
      const width = sheet.getColumn(col).width;
      const px = width ? Math.min(480, Math.max(64, Math.round(width * 7 + 5))) : 140;
      colgroup.push(`<col style="width:${px}px">`);
    }

    const renderRow = (rowNumber: number, tag: "th" | "td"): string => {
      const row = sheet.getRow(rowNumber);
      const cells: string[] = [];
      for (let col = 1; col <= maxCol; col++) {
        if (covered.has(`${rowNumber}:${col}`)) continue;
        const span = spans.get(`${rowNumber}:${col}`);
        const spanAttrs = span
          ? `${span.rowspan > 1 ? ` rowspan="${span.rowspan}"` : ""}${span.colspan > 1 ? ` colspan="${span.colspan}"` : ""}`
          : "";
        const cell = row.getCell(col);
        cells.push(`<${tag}${spanAttrs}${cellStyleAttributes(cell)}>${cellHtml(cell)}</${tag}>`);
      }
      return `<tr>${cells.join("")}</tr>`;
    };

    const [firstRow, ...restRows] = rowNumbers;
    const table = [
      `<table><colgroup>${colgroup.join("")}</colgroup>`,
      `<thead>${renderRow(firstRow!, "th")}</thead>`,
      restRows.length ? `<tbody>${restRows.map((r) => renderRow(r, "td")).join("")}</tbody>` : "",
      "</table>",
    ].join("");
    sections.push(`<section><h2>${escapeHtml(sheet.name)}</h2>${table}</section>`);
  }

  return renderSafePreviewHtml(sections.join(""));
}

function cellTextOf(cell: ExcelJS.Cell): string {
  return cell.type === ExcelJS.ValueType.Merge ? "" : cell.text.trim();
}
