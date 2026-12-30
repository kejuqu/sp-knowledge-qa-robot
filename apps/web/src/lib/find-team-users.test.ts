import assert from "node:assert/strict";
import test from "node:test";
import type { TeamUserMatch } from "@kqa/ai";
import { findTeamUsers } from "./find-team-users";

type RpcCall = { name: string; params: Record<string, unknown> };

function makeFakeClient(rows: unknown[] | Error) {
  const calls: RpcCall[] = [];
  const client = {
    rpc(name: string, params: Record<string, unknown>) {
      calls.push({ name, params });
      if (rows instanceof Error) return Promise.resolve({ data: null, error: { message: rows.message, code: "RPC_ERROR" } });
      return Promise.resolve({ data: rows, error: null });
    },
  };
  return { client, calls };
}

test("findTeamUsers 通过 RPC 查询并透传租户与关键词", async () => {
  const { client, calls } = makeFakeClient([]);
  await findTeamUsers(client as never, "t1", "张三");
  assert.deepEqual(calls, [
    { name: "search_team_users", params: { p_tenant_id: "t1", p_query: "张三" } },
  ]);
});

test("findTeamUsers 返回 RPC 结果行，RPC 错误向上抛出", async () => {
  const rows = [
    { id: "u1", name: "张三", email: "z@example.com" },
    { id: "u2", name: "张三丰", email: "zf@example.com" },
  ];
  const { client } = makeFakeClient(rows);
  const matches: TeamUserMatch[] = await findTeamUsers(client as never, "t1", "张");
  assert.deepEqual(matches, rows);

  const failing = makeFakeClient(new Error("boom"));
  await assert.rejects(() => findTeamUsers(failing.client as never, "t1", "张"), /boom/);

  const empty = makeFakeClient([]);
  assert.deepEqual(await findTeamUsers(empty.client as never, "t1", "不存在"), []);
});
