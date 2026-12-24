import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { renderExcelPreviewHtml } from "./excel-preview.ts";

test("Excel 原文件预览生成按 Sheet 分组的消毒 HTML 表格，保留合并单元格与基础样式", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("人员名单");
  sheet.addRow(["姓名", "岗位", "备注"]);
  sheet.addRow(["张三 <script>alert(1)</script>", "前端", "换行\n第二行"]);
  sheet.addRow(["", "后端", ""]);
  sheet.mergeCells("A2:A3");
  sheet.getCell("A1").font = { bold: true };
  sheet.getCell("B1").fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFD9E1F2" },
  };
  sheet.getCell("B2").alignment = { horizontal: "center" };
  sheet.getColumn(1).width = 28;

  const hidden = workbook.addWorksheet("隐藏表");
  hidden.state = "hidden";
  hidden.addRow(["不应出现"]);

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const html = await renderExcelPreviewHtml(buffer);

  assert.ok(html.includes("Content-Security-Policy"), "应注入 CSP meta");
  assert.ok(html.includes("<h2>人员名单</h2>"));
  assert.ok(!html.includes("隐藏表"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("张三 &lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(/rowspan="2"[^>]*>张三/.test(html) || /rowspan="2"/.test(html));
  assert.ok(html.includes('colspan="2"') || html.includes("<colgroup>"), "应输出列宽或合并信息");
  assert.ok(html.includes("background-color:#d9e1f2"), "应保留安全的底色");
  assert.ok(html.includes("text-align:center"), "应保留对齐方式");
  assert.ok(/换行<br\s*\/?>第二行/.test(html), "单元格内换行应保留为 <br>");
});

test("损坏的 xlsx 无法生成预览时抛出可读错误", async () => {
  await assert.rejects(
    () => renderExcelPreviewHtml(Buffer.from("bad")),
    /无法读取 Excel|无效的 XLSX/,
  );
});
