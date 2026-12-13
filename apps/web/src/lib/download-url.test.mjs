import assert from "node:assert/strict";
import { test } from "node:test";
import { withDownloadFilename } from "./download-url.ts";

test("中文文件名只编码一次，签名 URL 可解析回原始文件名", () => {
  const signedUrl =
    "https://example.supabase.co/storage/v1/object/sign/kqa-documents/t/d/original.pdf?token=abc.def.ghi";
  const result = withDownloadFilename(signedUrl, "业务流程与标准化作业手册.pdf");
  const url = new URL(result);
  assert.equal(url.searchParams.get("token"), "abc.def.ghi");
  assert.equal(url.searchParams.get("download"), "业务流程与标准化作业手册.pdf");
  assert.match(url.search, /download=%E4%B8%9A%E5%8A%A1/);
  assert.doesNotMatch(url.search, /%25E4/);
});

test("保留签名 URL 中已有的查询参数", () => {
  const signedUrl = "https://example.supabase.co/storage/v1/object/sign/b/k?token=t&cacheNonce=1";
  const url = new URL(withDownloadFilename(signedUrl, "项目复盘报告.docx"));
  assert.equal(url.searchParams.get("token"), "t");
  assert.equal(url.searchParams.get("cacheNonce"), "1");
  assert.equal(url.searchParams.get("download"), "项目复盘报告.docx");
});

test("过滤文件名中的换行符", () => {
  const url = new URL(withDownloadFilename("https://example.com/f?token=t", "a\r\nb.pdf"));
  assert.equal(url.searchParams.get("download"), "ab.pdf");
});
