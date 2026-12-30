-- 聊天总结邮件发件箱：幂等去重（idempotency_key 唯一）+ 租户隔离（RLS）。
CREATE TABLE public.email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid REFERENCES conversations(id),
  sender_id uuid NOT NULL REFERENCES users(id),
  to_email text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  message_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE INDEX idx_email_outbox_tenant ON public.email_outbox(tenant_id, created_at DESC);

GRANT SELECT,INSERT,UPDATE,DELETE ON public.email_outbox TO authenticated;
GRANT ALL ON public.email_outbox TO service_role;

ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;

CREATE POLICY email_outbox_tenant_access ON public.email_outbox FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.tenant_members m
      WHERE m.tenant_id = email_outbox.tenant_id
        AND m.user_id = (SELECT auth.uid())
        AND m.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.tenant_members m
      WHERE m.tenant_id = email_outbox.tenant_id
        AND m.user_id = (SELECT auth.uid())
        AND m.status = 'active'
    )
  );
