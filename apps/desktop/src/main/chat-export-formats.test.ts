import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  buildDocx,
  buildMarkdown,
  buildPlainText,
  buildStandaloneHtml,
  buildXlsx,
  type ChatExportDocument,
} from "./chat-export-formats";

const richMarkdown = [
  "### 工作时间",
  "每天工作 **8 小时**，办公时间 9:00 - 18:00。",
  "- 上午打卡",
  "- 下午打卡",
  "1. 第一步",
  "2. 第二步",
  "",
  "| 类型 | 规则 |",
  "| --- | --- |",
  "| 迟到A类 | 扣除50元/次 |",
  "",
  "```ts",
  "const city = \"北京\";",
  "```",
].join("\n");

function makeDoc(overrides: Partial<ChatExportDocument> = {}): ChatExportDocument {
  return {
    title: "考勤制度<说明>",
    exportedAt: "2026-12-13T06:00:00.000Z",
    includeCitations: true,
    messages: [
      { role: "user", content: "考勤是怎样的？" },
      {
        role: "assistant",
        content: richMarkdown,
        citations: [
          {
            documentId: "doc-1",
            filename: "员工手册.pdf",
            chunkIndex: 0,
            content: "每天工作8小时",
            score: 0.92,
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("chat-export-formats", () => {
  it("builds standalone HTML with escaped title, table, code, and citations", () => {
    const html = buildStandaloneHtml(makeDoc());
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('charset="utf-8"');
    expect(html).toContain("考勤制度&lt;说明&gt;");
    expect(html).toContain("<table>");
    expect(html).toContain("迟到A类");
    expect(html).toContain("<code");
    expect(html).toContain("员工手册.pdf");
  });

  it("omits citations in HTML when includeCitations is false", () => {
    const html = buildStandaloneHtml(makeDoc({ includeCitations: false }));
    expect(html).not.toContain("员工手册.pdf");
  });

  it("builds plain text without markdown markers while keeping table content", () => {
    const text = buildPlainText(makeDoc({ includeCitations: false }));
    expect(text).toContain("工作时间");
    expect(text).toContain("每天工作 8 小时");
    expect(text).toContain("上午打卡");
    expect(text).toContain("迟到A类");
    expect(text).toContain("扣除50元/次");
    expect(text).not.toContain("###");
    expect(text).not.toContain("**");
    expect(text).not.toContain("```");
  });

  it("keeps original markdown and appends citations only when enabled", () => {
    const withCitations = buildMarkdown(makeDoc());
    expect(withCitations).toContain(richMarkdown);
    expect(withCitations).toContain("引用来源");
    expect(withCitations).toContain("员工手册.pdf");

    const withoutCitations = buildMarkdown(makeDoc({ includeCitations: false }));
    expect(withoutCitations).not.toContain("员工手册.pdf");
  });

  it("builds a valid docx zip buffer", async () => {
    const bytes = await buildDocx(makeDoc());
    expect(bytes.length).toBeGreaterThan(1000);
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("builds xlsx with table worksheets when markdown tables exist", async () => {
    const bytes = await buildXlsx(makeDoc({ includeCitations: false }));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0];
    expect(sheet).toBeDefined();
    expect(sheet.getCell("A1").value).toBe("类型");
    expect(sheet.getCell("B1").value).toBe("规则");
    expect(sheet.getCell("A2").value).toBe("迟到A类");
    expect(sheet.getCell("B2").value).toBe("扣除50元/次");
  });

  it("builds xlsx conversation sheet when no markdown tables exist", async () => {
    const bytes = await buildXlsx(
      makeDoc({
        includeCitations: true,
        messages: [
          { role: "user", content: "你好" },
          {
            role: "assistant",
            content: "你好，有什么可以帮你？",
            citations: [
              {
                documentId: "doc-2",
                filename: "帮助中心.docx",
                chunkIndex: 1,
                content: "帮助内容",
              },
            ],
          },
        ],
      }),
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("对话记录");
    expect(sheet).toBeDefined();
    expect(sheet!.getCell("B1").value).toBe("角色");
    expect(sheet!.getCell("C1").value).toBe("内容");
    expect(sheet!.getCell("B3").value).toBe("助手");
    expect(sheet!.getCell("C3").value).toContain("有什么可以帮你");
    expect(sheet!.getCell("D3").value).toContain("帮助中心.docx");
  });
});
