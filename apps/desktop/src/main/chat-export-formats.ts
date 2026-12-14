import {
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type FileChild,
} from "docx";
import ExcelJS from "exceljs";
import { marked, Renderer, type Token, type Tokens } from "marked";

export type ChatExportFormat = "docx" | "pdf" | "md" | "txt" | "html" | "xlsx";

export interface ChatExportCitation {
  documentId: string;
  filename: string;
  chunkIndex: number;
  content: string;
  score?: number;
}

export interface ChatExportMessage {
  role: "user" | "assistant";
  content: string;
  citations?: ChatExportCitation[] | null;
}

export interface ChatExportDocument {
  title: string;
  messages: ChatExportMessage[];
  includeCitations: boolean;
  exportedAt: string;
}

interface ExportTable {
  title: string;
  headers: string[];
  rows: string[][];
}

const HEADING_LEVELS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

const TABLE_BORDERS = {
  top: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
  bottom: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
  left: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
  right: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
  insideVertical: { style: BorderStyle.SINGLE, size: 1, color: "CBD5E1" },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isSafeUrl(href: string): boolean {
  return /^(https?:|mailto:|#|\/)/i.test(href.trim());
}

/** Escape raw HTML tokens so exported HTML/PDF never executes embedded markup or scripts. */
class SafeMarkdownRenderer extends Renderer {
  override html(html: string): string {
    return escapeHtml(html);
  }

  override link(href: string, title: string | null | undefined, text: string): string {
    if (!isSafeUrl(href)) return text;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    return `<a href="${escapeHtml(href)}"${titleAttr} rel="noreferrer">${text}</a>`;
  }

  override image(href: string, _title: string | null, text: string): string {
    if (!/^https?:/i.test(href.trim())) return escapeHtml(text);
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}">`;
  }
}

const htmlRenderer = new SafeMarkdownRenderer();

function renderMarkdownToHtml(markdown: string): string {
  return marked.parse(markdown, { gfm: true, renderer: htmlRenderer, async: false }) as string;
}

function inlineTokensToText(tokens: Token[] | undefined): string {
  if (!tokens) return "";
  let out = "";
  for (const token of tokens) {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
      case "link":
        out += inlineTokensToText((token as Tokens.Strong).tokens) || (token as Tokens.Link).text;
        break;
      case "codespan":
      case "text":
      case "escape":
        out += (token as Tokens.Codespan | Tokens.Text).text;
        break;
      case "br":
        out += "\n";
        break;
      case "image":
        out += (token as Tokens.Image).text;
        break;
      case "html":
        out += (token as Tokens.HTML).text.replace(/<[^>]*>/g, "");
        break;
      default:
        out += (token as { text?: string }).text ?? "";
    }
  }
  return out;
}

function listItemToText(item: Tokens.ListItem): string {
  return item.tokens
    .map((child) => {
      if (child.type === "text" || child.type === "paragraph") {
        const textToken = child as Tokens.Paragraph | Tokens.Text;
        return textToken.tokens ? inlineTokensToText(textToken.tokens) : textToken.text;
      }
      return blockTokensToText(child);
    })
    .filter(Boolean)
    .join("\n");
}

function blockTokensToText(token: Token, indent = ""): string {
  switch (token.type) {
    case "heading":
    case "paragraph": {
      const t = token as Tokens.Heading | Tokens.Paragraph;
      return (t.tokens ? inlineTokensToText(t.tokens) : "") || t.text;
    }
    case "text": {
      const t = token as Tokens.Text;
      return t.tokens ? inlineTokensToText(t.tokens) : t.text;
    }
    case "code":
      return (token as Tokens.Code).text;
    case "blockquote": {
      const t = token as Tokens.Blockquote;
      return (t.tokens ?? []).map((child) => `${indent}> ${blockTokensToText(child, indent)}`).join("\n");
    }
    case "list": {
      const t = token as Tokens.List;
      const start = typeof t.start === "number" ? t.start : 1;
      return t.items
        .map((item, index) => {
          const marker = t.ordered ? `${start + index}. ` : "- ";
          const lines = listItemToText(item).split("\n");
          return [
            `${indent}${marker}${lines[0] ?? ""}`,
            ...lines.slice(1).map((line) => `${indent}${" ".repeat(marker.length)}${line}`),
          ].join("\n");
        })
        .join("\n");
    }
    case "table": {
      const t = token as Tokens.Table;
      const header = t.header.map((cell) => inlineTokensToText(cell.tokens)).join(" | ");
      const rows = t.rows.map((row) =>
        row.map((cell) => inlineTokensToText(cell.tokens)).join(" | "),
      );
      return [header, ...rows].join("\n");
    }
    case "hr":
      return "---";
    case "html":
      return (token as Tokens.HTML).text.replace(/<[^>]*>/g, "");
    case "space":
      return "";
    default:
      return (token as { text?: string }).text ?? "";
  }
}

function markdownToPlainText(markdown: string): string {
  return marked
    .lexer(markdown, { gfm: true })
    .map((token) => blockTokensToText(token))
    .filter(Boolean)
    .join("\n\n");
}

function extractTables(doc: ChatExportDocument): ExportTable[] {
  const tables: ExportTable[] = [];
  for (const message of doc.messages) {
    if (message.role !== "assistant") continue;
    let lastHeading = "";
    for (const token of marked.lexer(message.content, { gfm: true })) {
      if (token.type === "heading") {
        lastHeading = (token as Tokens.Heading).text;
      } else if (token.type === "table") {
        const tableToken = token as Tokens.Table;
        tables.push({
          title: lastHeading || `表格 ${tables.length + 1}`,
          headers: tableToken.header.map((cell) => inlineTokensToText(cell.tokens)),
          rows: tableToken.rows.map((row) => row.map((cell) => inlineTokensToText(cell.tokens))),
        });
      }
    }
  }
  return tables;
}

function formatCitations(citations: ChatExportCitation[] | null | undefined): string[] {
  if (!citations?.length) return [];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const c of citations) {
    const key = `${c.documentId}:${c.chunkIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`${c.filename}（第${c.chunkIndex + 1}段）`);
  }
  return lines;
}

export function buildMarkdown(doc: ChatExportDocument): string {
  const lines: string[] = [`# ${doc.title}`, "", `> 导出时间：${doc.exportedAt}`, ""];
  for (const message of doc.messages) {
    lines.push(message.role === "user" ? "## 问题" : "## 回答", "", message.content, "");
    if (doc.includeCitations && message.role === "assistant" && message.citations?.length) {
      lines.push("### 引用来源", "");
      for (const citation of formatCitations(message.citations)) {
        lines.push(`- ${citation}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n").replace(/\n{4,}/g, "\n\n\n");
}

export function buildPlainText(doc: ChatExportDocument): string {
  const sections: string[] = [`${doc.title}\n导出时间：${doc.exportedAt}`];
  for (const message of doc.messages) {
    const role = message.role === "user" ? "问" : "答";
    sections.push(`${role}：${markdownToPlainText(message.content)}`);
    if (doc.includeCitations && message.role === "assistant" && message.citations?.length) {
      sections.push(`引用来源：\n${formatCitations(message.citations).join("\n")}`);
    }
  }
  return `${sections.join("\n\n")}\n`;
}

const HTML_STYLES = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { max-width: 760px; margin: 0 auto; padding: 32px 24px; color: #1e293b; background: #ffffff;
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; line-height: 1.75; }
  h1 { font-size: 24px; margin: 0 0 8px; } h2 { font-size: 18px; margin: 28px 0 10px; color: #0f172a; }
  h3 { font-size: 16px; margin: 20px 0 8px; } p { margin: 8px 0; }
  .meta { color: #64748b; font-size: 13px; margin-bottom: 24px; }
  .citations { margin-top: 12px; padding: 10px 14px; background: #f8fafc; border-radius: 8px; font-size: 13px; color: #475569; }
  .citations ul { margin: 6px 0 0; padding-left: 20px; }
  pre { padding: 12px 14px; background: #f1f5f9; border-radius: 8px; overflow-x: auto; font-size: 13px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; }
  p code, li code { padding: 2px 5px; background: #f1f5f9; border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 14px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  blockquote { margin: 12px 0; padding: 4px 14px; border-left: 3px solid #94a3b8; color: #475569; }
  a { color: #15803d; }
  @page { size: A4; margin: 18mm 16mm; }
  @media print { body { max-width: none; padding: 0; } h2, h3, table, pre { break-inside: avoid; } }
`;

export function buildStandaloneHtml(doc: ChatExportDocument): string {
  const parts: string[] = [
    `<h1>${escapeHtml(doc.title)}</h1>`,
    `<div class="meta">导出时间：${escapeHtml(doc.exportedAt)}</div>`,
  ];
  for (const message of doc.messages) {
    const label = message.role === "user" ? "问题" : "回答";
    parts.push(`<h2>${label}</h2>`, renderMarkdownToHtml(message.content));
    if (doc.includeCitations && message.role === "assistant" && message.citations?.length) {
      const items = formatCitations(message.citations).map((c) => `<li>${escapeHtml(c)}</li>`).join("");
      parts.push(`<div class="citations"><strong>引用来源</strong><ul>${items}</ul></div>`);
    }
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>${HTML_STYLES}</style>
</head>
<body>
${parts.join("\n")}
</body>
</html>`;
}

function safeSheetName(raw: string, used: Set<string>): string {
  const base = raw.replace(/[\\/?*[\]:]/g, "_").trim().slice(0, 28) || "Sheet";
  let name = base;
  let counter = 2;
  while (used.has(name)) {
    const suffix = `_${counter++}`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(name);
  return name;
}

export async function buildXlsx(doc: ChatExportDocument): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  const used = new Set<string>();
  const tables = extractTables(doc);

  if (tables.length > 0) {
    for (const table of tables) {
      const sheet = workbook.addWorksheet(safeSheetName(table.title, used));
      const columnCount = Math.max(table.headers.length, ...table.rows.map((r) => r.length), 1);
      sheet.columns = Array.from({ length: columnCount }, (_, index) => ({
        key: `c${index}`,
        width: 22,
      }));
      sheet.addRow(table.headers);
      sheet.getRow(1).font = { bold: true };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
      for (const row of table.rows) sheet.addRow(row);
    }
  } else {
    const sheet = workbook.addWorksheet("对话记录");
    sheet.columns = [
      { header: "序号", key: "index", width: 8 },
      { header: "角色", key: "role", width: 10 },
      { header: "内容", key: "content", width: 80 },
      { header: "引用来源", key: "citations", width: 40 },
    ];
    sheet.getRow(1).font = { bold: true };
    doc.messages.forEach((message, index) => {
      sheet.addRow({
        index: index + 1,
        role: message.role === "user" ? "用户" : "助手",
        content: message.content,
        citations:
          doc.includeCitations && message.citations?.length
            ? formatCitations(message.citations).join("、")
            : "",
      });
    });
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

function inlineTokensToRuns(tokens: Token[] | undefined, bold = false, italic = false): Array<TextRun | ExternalHyperlink> {
  if (!tokens) return [];
  const runs: Array<TextRun | ExternalHyperlink> = [];
  for (const token of tokens) {
    switch (token.type) {
      case "strong":
        runs.push(...inlineTokensToRuns(token.tokens, true, italic));
        break;
      case "em":
        runs.push(...inlineTokensToRuns(token.tokens, bold, true));
        break;
      case "codespan":
        runs.push(new TextRun({ text: token.text, font: "Menlo", shading: { type: ShadingType.CLEAR, fill: "F1F5F9" } }));
        break;
      case "link":
        if (isSafeUrl(token.href)) {
          runs.push(
            new ExternalHyperlink({
              link: token.href,
              children: [new TextRun({ text: inlineTokensToText(token.tokens) || token.text, style: "Hyperlink", bold, italics: italic })],
            }),
          );
        } else {
          runs.push(new TextRun({ text: inlineTokensToText(token.tokens) || token.text, bold, italics: italic }));
        }
        break;
      case "br":
        runs.push(new TextRun({ break: 1 }));
        break;
      default:
        runs.push(new TextRun({ text: inlineTokensToText([token]), bold, italics: italic }));
    }
  }
  return runs;
}

function tableToDocx(token: Tokens.Table): Table {
  const toRow = (cells: Tokens.TableCell[], isHeader: boolean) =>
    new TableRow({
      tableHeader: isHeader,
      children: cells.map(
        (cell) =>
          new TableCell({
            shading: isHeader ? { type: ShadingType.CLEAR, fill: "F1F5F9" } : undefined,
            margins: { top: 80, bottom: 80, left: 120, right: 120 },
            children: [
              new Paragraph({
                children: inlineTokensToRuns(cell.tokens, isHeader),
              }),
            ],
          }),
      ),
    });
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS,
    rows: [toRow(token.header, true), ...token.rows.map((row) => toRow(row, false))],
  });
}

function blockTokensToDocx(tokens: Token[]): FileChild[] {
  const children: FileChild[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case "heading": {
        const t = token as Tokens.Heading;
        children.push(
          new Paragraph({
            heading: HEADING_LEVELS[Math.min(t.depth, 6) - 1],
            children: inlineTokensToRuns(t.tokens),
          }),
        );
        break;
      }
      case "paragraph":
      case "text": {
        const t = token as Tokens.Paragraph | Tokens.Text;
        children.push(
          new Paragraph({
            spacing: { after: 120 },
            children: inlineTokensToRuns(t.tokens ?? [{ type: "text", text: t.text, raw: t.text }]),
          }),
        );
        break;
      }
      case "list": {
        const t = token as Tokens.List;
        const start = typeof t.start === "number" ? t.start : 1;
        t.items.forEach((item, index) => {
          const prefix = t.ordered ? `${start + index}. ` : "• ";
          for (const child of item.tokens) {
            if (child.type === "text" || child.type === "paragraph") {
              const textChild = child as Tokens.Paragraph | Tokens.Text;
              children.push(
                new Paragraph({
                  indent: { left: 360 },
                  spacing: { after: 60 },
                  children: [new TextRun({ text: prefix }), ...inlineTokensToRuns(textChild.tokens)],
                }),
              );
            } else {
              children.push(...blockTokensToDocx([child]));
            }
          }
        });
        break;
      }
      case "code": {
        const t = token as Tokens.Code;
        children.push(
          new Paragraph({
            shading: { type: ShadingType.CLEAR, fill: "F1F5F9" },
            spacing: { before: 120, after: 120 },
            indent: { left: 200 },
            children: t.text.split("\n").flatMap((line, i) => [
              new TextRun({ text: line, font: "Menlo", size: 20, break: i > 0 ? 1 : undefined }),
            ]),
          }),
        );
        break;
      }
      case "blockquote":
        children.push(
          new Paragraph({
            indent: { left: 360 },
            border: { left: { style: BorderStyle.SINGLE, size: 6, color: "94A3B8" } },
            children: [new TextRun({ text: blockTokensToText(token).replace(/^> /gm, ""), color: "475569" })],
          }),
        );
        break;
      case "table":
        children.push(tableToDocx(token as Tokens.Table), new Paragraph({ spacing: { after: 120 } }));
        break;
      case "hr":
        children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: "CBD5E1" } } }));
        break;
      default:
        if ((token as { text?: string }).text) {
          children.push(new Paragraph({ children: [new TextRun({ text: (token as { text: string }).text })] }));
        }
    }
  }
  return children;
}

export async function buildDocx(doc: ChatExportDocument): Promise<Uint8Array> {
  const children: FileChild[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: doc.title })] }),
    new Paragraph({ spacing: { after: 240 }, children: [new TextRun({ text: `导出时间：${doc.exportedAt}`, color: "64748B", size: 20 })] }),
  ];
  for (const message of doc.messages) {
    const isUser = message.role === "user";
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: isUser ? "问题" : "回答" })],
      }),
    );
    if (isUser) {
      children.push(
        new Paragraph({
          spacing: { after: 120 },
          children: [new TextRun({ text: message.content })],
        }),
      );
    } else {
      children.push(...blockTokensToDocx(marked.lexer(message.content, { gfm: true })));
    }
    if (doc.includeCitations && !isUser && message.citations?.length) {
      children.push(
        new Paragraph({
          spacing: { before: 120, after: 60 },
          children: [new TextRun({ text: "引用来源", bold: true, size: 20 })],
        }),
      );
      for (const citation of formatCitations(message.citations)) {
        children.push(
          new Paragraph({
            indent: { left: 240 },
            children: [new TextRun({ text: `• ${citation}`, size: 18, color: "475569" })],
          }),
        );
      }
    }
  }

  const document = new Document({
    sections: [{ children }],
  });
  const buffer = await Packer.toBuffer(document);
  return new Uint8Array(buffer);
}
