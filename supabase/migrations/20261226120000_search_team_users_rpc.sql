-- 团队成员查找 RPC：供聊天"总结发送邮件"工具按姓名解析同租户成员邮箱。
-- SECURITY DEFINER 绕开 tenant_members 的 members_read 限制（普通成员也可见同租户成员），
-- 但函数内显式校验调用者是目标租户的 active 成员，防止跨租户枚举。
CREATE OR REPLACE FUNCTION public.search_team_users(p_tenant_id uuid, p_query text)
RETURNS TABLE(id uuid, name text, email text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id, u.name, u.email
  FROM public.tenant_members m
  JOIN public.users u ON u.id = m.user_id
  WHERE m.tenant_id = p_tenant_id
    AND m.status = 'active'
    AND length(btrim(p_query)) BETWEEN 1 AND 100
    AND u.name ILIKE '%' || btrim(p_query) || '%'
    AND EXISTS (
      SELECT 1 FROM public.tenant_members c
      WHERE c.tenant_id = p_tenant_id
        AND c.user_id = (SELECT auth.uid())
        AND c.status = 'active'
    )
  ORDER BY u.name
  LIMIT 10;
$$;

REVOKE EXECUTE ON FUNCTION public.search_team_users(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_team_users(uuid, text) TO authenticated;
