import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeCorrectedTranscript } from "./transcript-correction.ts";

test("普通纠错文本原样保留并去除首尾空白", () => {
  assert.equal(
    sanitizeCorrectedTranscript("  上个季度的销售额是多少？  ", " fallback "),
    "上个季度的销售额是多少？",
  );
});

test("剥离模型偶尔包裹的 Markdown 代码块和整体引号", () => {
  assert.equal(sanitizeCorrectedTranscript("```text\n你好，世界\n```", "fallback"), "你好，世界");
  assert.equal(sanitizeCorrectedTranscript("```\nReact 组件\n```", "fallback"), "React 组件");
  assert.equal(sanitizeCorrectedTranscript("“你好，世界”", "fallback"), "你好，世界");
  assert.equal(sanitizeCorrectedTranscript('"Hello world"', "fallback"), "Hello world");
});

test("句子内部或结尾的正常引号不能被误删", () => {
  assert.equal(sanitizeCorrectedTranscript("他说“你好”", "fallback"), "他说“你好”");
});

test("模型返回空白内容时回退到原始识别文本", () => {
  assert.equal(sanitizeCorrectedTranscript("   ", "原始识别"), "原始识别");
  assert.equal(sanitizeCorrectedTranscript("```\n\n```", "原始识别"), "原始识别");
});
