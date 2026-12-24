import test from "node:test";
import assert from "node:assert/strict";
import {
  LlmApiError,
  asLlmStream,
  describeError,
  isLlmApiError,
  toLlmApiError,
} from "./errors.ts";

test("toLlmApiError 把普通错误包装成 LlmApiError 并保留 cause", () => {
  const original = new Error("500 Failed to parse tools: Unsupported tool type");
  const wrapped = toLlmApiError(original);

  assert.ok(isLlmApiError(wrapped));
  assert.equal((wrapped as LlmApiError).cause, original);
});

test("toLlmApiError 原样透传 LlmApiError 与 AbortError", () => {
  const llmError = new LlmApiError("LLM 调用失败", { cause: new Error("x") });
  assert.equal(toLlmApiError(llmError), llmError);

  const abort = new Error("aborted");
  abort.name = "AbortError";
  assert.equal(toLlmApiError(abort), abort);
});

test("asLlmStream 把迭代期错误归类为 LLM 错误，正常迭代不受影响", async () => {
  const ok = asLlmStream(
    (async function* () {
      yield "a";
      yield "b";
    })(),
  );
  const chunks: string[] = [];
  for await (const chunk of ok) chunks.push(chunk);
  assert.deepEqual(chunks, ["a", "b"]);

  const failing = asLlmStream(
    (async function* () {
      yield "a";
      throw new Error("connection reset");
    })(),
  );
  await assert.rejects(async () => {
    for await (const chunk of failing) void chunk;
  }, (error: unknown) => isLlmApiError(error) && describeError(error).includes("connection reset"));
});

test("describeError 沿 cause 链收集各层信息，连接失败能定位到具体地址", () => {
  assert.equal(
    describeError(new LlmApiError("LLM 调用失败", { cause: new Error("provider 500 detail") })),
    "LLM 调用失败 ← provider 500 detail",
  );

  const refused = new Error("connect ECONNREFUSED 127.0.0.1:11434");
  const fetchFailed = new Error("fetch failed", { cause: refused });
  const connectionError = new Error("Connection error.", { cause: fetchFailed });
  assert.equal(
    describeError(connectionError),
    "Connection error. ← fetch failed ← connect ECONNREFUSED 127.0.0.1:11434",
  );

  assert.equal(describeError(new Error("plain")), "plain");
  assert.equal(describeError("weird"), "weird");
});
