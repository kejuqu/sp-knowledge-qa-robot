import { getTenantUser } from "@/lib/tenant-user";
import { NextResponse } from "next/server";
import { result } from "@kqa/db";
import { getSupabaseServerClient } from "@kqa/auth/next";
import { streamChatExportDraft } from "@kqa/ai";
import { getModelConfigForTenant } from "@/lib/model-config";

/** POST /api/conversations/[id]/export-draft — 按需将当前会话整理为 Markdown 总结稿（不落库） */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getTenantUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as { instruction?: unknown };
  const instruction =
    typeof body.instruction === "string" && body.instruction.trim()
      ? body.instruction.trim().slice(0, 500)
      : "总结成结构清晰的 QA 问答形式";

  const client = await getSupabaseServerClient();
  const conversation = await result(
    client
      .from("conversations")
      .select("id, title")
      .eq("id", id)
      .eq("owner_id", user.sub)
      .maybeSingle(),
  );
  if (!conversation) return NextResponse.json({ error: "对话不存在" }, { status: 404 });

  const messages = await result(
    client.from("messages").select("role, content").eq("conversation_id", id).order("created_at"),
  );
  if (!messages?.length) {
    return NextResponse.json({ error: "当前会话还没有可导出的内容。" }, { status: 400 });
  }

  try {
    const config = await getModelConfigForTenant(user.tenantId);
    const draft = await streamChatExportDraft({
      messages: messages as Array<{ role: string; content: string }>,
      instruction,
      title: conversation.title ?? undefined,
      config,
      signal: request.signal,
    });
    let markdown = "";
    for await (const chunk of draft) markdown += chunk;
    if (!markdown.trim()) {
      return NextResponse.json({ error: "整理文档失败，请稍后重试" }, { status: 502 });
    }
    return NextResponse.json({ markdown, title: conversation.title ?? null });
  } catch (err) {
    if (request.signal.aborted) throw err;
    console.error("[chat-export-draft] failed:", err);
    return NextResponse.json({ error: "整理文档失败，请稍后重试" }, { status: 500 });
  }
}
