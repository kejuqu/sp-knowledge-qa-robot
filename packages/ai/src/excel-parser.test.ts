import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { excelToMarkdown } from "./excel-parser.ts";
import { extractText, isSupportedFile } from "./parsers.ts";

async function buildWorkbook(
  sheets: Array<{ name: string; rows: unknown[][]; hidden?: boolean }>,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const { name, rows, hidden } of sheets) {
    const sheet = workbook.addWorksheet(name);
    if (hidden) sheet.state = "hidden";
    for (const row of rows) sheet.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("多 Sheet 表格分别生成二级标题和按行键值对记录，跳过空 Sheet 与隐藏 Sheet", async () => {
  const buffer = await buildWorkbook([
    { name: "空表", rows: [] },
    { name: "隐藏表", rows: [["密钥"], ["secret"]], hidden: true },
    {
      name: "产品参数",
      rows: [
        ["型号", "重量(kg)", "说明"],
        ["A-100", 12.5, "支持 | 双模\n切换"],
        ["A-101", "", "仅基础参数"],
        [],
        ["B-200", 8, "轻量款"],
      ],
    },
    {
      name: "制度条款",
      rows: [
        ["条款", "内容"],
        ["考勤", "朝九晚六"],
      ],
    },
  ]);

  const markdown = await excelToMarkdown(buffer);
  assert.ok(!markdown.includes("隐藏表"));
  assert.ok(!markdown.includes("空表"));
  assert.ok(!markdown.includes("| --- |"), "入库文本不再使用无列名绑定的纯表格行");
  assert.ok(
    markdown.includes("## 产品参数\n\n型号：A-100；重量(kg)：12.5；说明：支持 | 双模 切换"),
  );
  assert.ok(markdown.includes("型号：A-101；说明：仅基础参数"), "空单元格应省略对应字段");
  assert.ok(markdown.includes("型号：B-200；重量(kg)：8；说明：轻量款"));
  assert.ok(markdown.includes("## 制度条款\n\n条款：考勤；内容：朝九晚六"));
});

test("自动识别中英文 Question/Answer 表头并输出逐条问答文本块", async () => {
  const buffer = await buildWorkbook([
    {
      name: "English QA",
      rows: [
        ["Category", "question", "ANSWER"],
        ["部署", "如何重启服务？", "运行 pnpm restart"],
        ["", "   ", "没有问题的答案行应跳过"],
      ],
    },
    {
      name: "中文问答",
      rows: [
        ["问题", "答案"],
        ["如何重置密码？", "在设置页点击重置密码"],
      ],
    },
  ]);

  const markdown = await excelToMarkdown(buffer);
  assert.ok(markdown.includes("## English QA"));
  assert.ok(markdown.includes("问题：如何重启服务？\n答案：运行 pnpm restart"));
  assert.ok(!markdown.includes("没有问题的答案行"));
  assert.ok(markdown.includes("## 中文问答"));
  assert.ok(markdown.includes("问题：如何重置密码？\n答案：在设置页点击重置密码"));
  assert.ok(!markdown.includes("| --- |"));
});

test("长表格按行键值对小批量分组，单组控制在 360 字符以内避免语义稀释", async () => {
  const rows: unknown[][] = [["编号", "详细规则"]];
  for (let i = 1; i <= 30; i++) {
    rows.push([`R-${String(i).padStart(3, "0")}`, `第 ${i} 条规则：${"内容".repeat(20)}`]);
  }
  const buffer = await buildWorkbook([{ name: "长表", rows }]);
  const markdown = await excelToMarkdown(buffer);
  const segments = markdown.replace(/^## 长表\n\n/, "").split(/\n{2,}(?=编号：R-)/);
  assert.ok(segments.length >= 4, `长表格应拆成多个小分组，实际 ${segments.length}`);
  for (const segment of segments) {
    assert.ok(segment.startsWith("编号：R-"), segment.slice(0, 30));
    assert.ok(segment.length <= 360, `单组过长: ${segment.length}`);
  }
  assert.ok(markdown.includes("编号：R-001；详细规则："));
  assert.ok(markdown.includes("编号：R-030；详细规则："));
});

test("损坏或加密的 xlsx 抛出可读错误，extractText 与 isSupportedFile 支持 xlsx", async () => {
  assert.equal(isSupportedFile("报表.xlsx"), true);
  await assert.rejects(
    () => excelToMarkdown(Buffer.from("not a zip")),
    /无法读取 Excel|无效的 XLSX/,
  );
  const buffer = await buildWorkbook([{ name: "S", rows: [["列"], ["值"]] }]);
  assert.equal(await extractText(buffer, "report.xlsx"), "## S\n\n列：值");
  assert.equal(
    await extractText(
      buffer,
      "report.bin",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    "## S\n\n列：值",
  );
});
