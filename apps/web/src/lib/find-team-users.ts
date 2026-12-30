import type { SupabaseClient } from "@supabase/supabase-js";
import type { TeamUserMatch } from "@kqa/ai";

/**
 * 在调用者当前租户内按姓名查找成员（search_team_users RPC）。
 * RPC 为 SECURITY DEFINER，内部校验调用者是目标租户的 active 成员，
 * 作用域严格限定 tenantId，防止跨租户邮箱泄露；查询与过滤在服务端完成。
 */
export async function findTeamUsers(
  client: SupabaseClient,
  tenantId: string,
  query: string,
): Promise<TeamUserMatch[]> {
  const { data, error } = await client.rpc("search_team_users", {
    p_tenant_id: tenantId,
    p_query: query,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return (data ?? []) as TeamUserMatch[];
}
