import test from "node:test";
import assert from "node:assert/strict";
import { resolveAgentHistory } from "./chat-agent-request";

const dbMessages = [
  { role: "user", content: "Q1" },
  { role: "assistant", content: "A1" },
  { role: "user", content: "Q2" },
];

test("non-resume moves the trailing user message out of agent history", () => {
  assert.deepEqual(resolveAgentHistory(dbMessages, false), {
    history: [
      { role: "user", content: "Q1" },
      { role: "assistant", content: "A1" },
    ],
    userMessage: "Q2",
  });
});

test("resume keeps the persisted current-turn user message in agent history", () => {
  assert.deepEqual(resolveAgentHistory(dbMessages, true), {
    history: dbMessages,
    userMessage: undefined,
  });
});

test("single-turn desktop edit uses the submitted question and no stale assistant history", () => {
  const rows = [
    { id: "q1", role: "user", content: "Q1 edited in DB" },
    { id: "a1", role: "assistant", content: "A1 stale" },
  ];

  assert.deepEqual(resolveAgentHistory(rows, false, "q1", "Q1 submitted"), {
    history: [],
    userMessage: "Q1 submitted",
  });
});

test("desktop edit with later turns keeps only turns before the edited question", () => {
  const rows = [
    { id: "q1", role: "user", content: "Q1" },
    { id: "a1", role: "assistant", content: "A1" },
    { id: "q2", role: "user", content: "Q2 edited in DB" },
    { id: "a2", role: "assistant", content: "A2 stale" },
    { id: "q3", role: "user", content: "Q3 later" },
    { id: "a3", role: "assistant", content: "A3 later" },
  ];

  assert.deepEqual(resolveAgentHistory(rows, false, "q2", "Q2 submitted"), {
    history: [
      { id: "q1", role: "user", content: "Q1" },
      { id: "a1", role: "assistant", content: "A1" },
    ],
    userMessage: "Q2 submitted",
  });
});

test("resume during an edit excludes the replaced answer and later turns", () => {
  const rows = [
    { id: "q1", role: "user", content: "Q1" },
    { id: "a1", role: "assistant", content: "A1" },
    { id: "q2", role: "user", content: "Q2 edited in DB" },
    { id: "a2", role: "assistant", content: "A2 stale" },
    { id: "q3", role: "user", content: "Q3 later" },
  ];

  assert.deepEqual(resolveAgentHistory(rows, true, "q2", "Q2 submitted"), {
    history: rows.slice(0, 3),
    userMessage: undefined,
  });
});
