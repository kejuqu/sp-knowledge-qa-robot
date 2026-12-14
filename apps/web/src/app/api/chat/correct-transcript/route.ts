import { NextResponse } from "next/server";
import { correctSpeechTranscript, MAX_TRANSCRIPT_LENGTH } from "@kqa/ai";
import { getTenantUser } from "@/lib/tenant-user";
import { getModelConfigForTenant } from "@/lib/model-config";

/**
 * POST /api/chat/correct-transcript
 * body: { text: string }
 * 响应：{ corrected: string }；模型纠错失败返回 502，前端保留原始识别文本。
 */
export async function POST(request: Request) {
  const user = await getTenantUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const rawText = (body as { text?: unknown } | null)?.text;
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text || text.length > MAX_TRANSCRIPT_LENGTH) {
    return NextResponse.json({ error: "invalid transcript" }, { status: 400 });
  }

  try {
    const config = await getModelConfigForTenant(user.tenantId);
    const corrected = await correctSpeechTranscript(text, config, request.signal);
    return NextResponse.json({ corrected });
  } catch (error) {
    if (request.signal.aborted) return new NextResponse(null, { status: 499 });
    console.error("[speech-correction] failed:", error);
    return NextResponse.json({ error: "correction_failed" }, { status: 502 });
  }
}
