import test from "node:test";
import assert from "node:assert/strict";
import { getDocumentSplitOptions, splitDocumentText } from "./ingest.ts";

test("Excel 文档使用更小的切分粒度，普通文档保持默认 800 字符", () => {
  assert.deepEqual(getDocumentSplitOptions("报表.xlsx"), { chunkSize: 400, chunkOverlap: 40 });
  assert.deepEqual(getDocumentSplitOptions("手册.pdf"), {});
  assert.deepEqual(getDocumentSplitOptions("说明.md"), {});
});

test("400 字符粒度下，两个 260 字符的 Excel 记录组不会被重新合并成 520 字符大块", async () => {
  const group = "姓名：测试员工；调休日期：2026.01.20 ~ 2026.02.08；" + "备注：正常调休".repeat(32);
  assert.ok(group.length > 250 && group.length < 300);
  const text = `## 调休日期\n\n${group}\n\n${group.replace("测试员工", "李四")}`;
  const chunks = await splitDocumentText(text, getDocumentSplitOptions("report.xlsx"));
  assert.equal(chunks.length, 2, `应保持两个独立分块，实际 ${chunks.length}`);
  for (const chunk of chunks) assert.ok(chunk.length <= 450);
});
