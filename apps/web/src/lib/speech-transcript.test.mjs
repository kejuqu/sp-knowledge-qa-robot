import assert from "node:assert/strict";
import { test } from "node:test";
import { collectTranscript, joinTranscript, replaceLastVoiceSegment } from "./speech-transcript.ts";

test("从语音识别结果中区分已定稿和临时识别文本，重复触发不会重复累加", () => {
  const first = collectTranscript([
    { isFinal: true, 0: { transcript: "帮我查一下" } },
    { isFinal: false, 0: { transcript: "上个季度" } },
  ]);
  assert.deepEqual(first, { finalText: "帮我查一下", interimText: "上个季度" });

  const second = collectTranscript([
    { isFinal: true, 0: { transcript: "帮我查一下" } },
    { isFinal: true, 0: { transcript: "上个季度的销售额" } },
    { isFinal: false, 0: { transcript: "是多少" } },
  ]);
  assert.deepEqual(second, { finalText: "帮我查一下上个季度的销售额", interimText: "是多少" });
});

test("兼容类数组的 SpeechRecognitionResultList 并忽略空片段", () => {
  const listLike = {
    length: 2,
    0: { isFinal: true, length: 1, 0: { transcript: "  " } },
    1: { isFinal: false, length: 1, 0: { transcript: "销售额" } },
  };
  assert.deepEqual(collectTranscript(listLike), { finalText: "", interimText: "销售额" });
});

test("已有输入和语音文本之间按需补空格，标点前后不额外加空格", () => {
  assert.equal(joinTranscript("", "你好"), "你好");
  assert.equal(joinTranscript("   ", "你好"), "你好");
  assert.equal(joinTranscript("帮我查一下", "上个季度销售额"), "帮我查一下上个季度销售额");
  assert.equal(joinTranscript("Hello", "world"), "Hello world");
  assert.equal(joinTranscript("Hello ", "world"), "Hello world");
  assert.equal(joinTranscript("已录入内容（", "备注"), "已录入内容（备注");
  assert.equal(joinTranscript("你好", "，谢谢"), "你好，谢谢");
});

test("纠错完成后只替换最后一段语音原文，保留用户随后输入的内容", () => {
  assert.equal(
    replaceLastVoiceSegment("前言 原始错字 后补内容", "原始错字", "纠正后文字"),
    "前言 纠正后文字 后补内容",
  );
  assert.equal(replaceLastVoiceSegment("重复词 和 重复词", "重复词", "替换词"), "重复词 和 替换词");
});

test("语音原文已被用户删除或清空时不把纠错结果塞回输入框", () => {
  assert.equal(replaceLastVoiceSegment("", "原始错字", "纠正后文字"), "");
  assert.equal(replaceLastVoiceSegment("手动改过了", "原始错字", "纠正后文字"), "手动改过了");
});
