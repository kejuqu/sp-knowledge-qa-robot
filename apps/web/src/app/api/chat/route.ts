import { getTenantUser } from "@/lib/tenant-user";
import { NextResponse } from "next/server";
import { result } from "@kqa/db";
import { getSupabaseServerClient } from "@kqa/auth/next";
import { hasLocalSmtp } from "@kqa/auth/mail";
import { findTeamUsers } from "@/lib/find-team-users";
import {
  createChatModel,
  describeError,
  isLlmApiError,
  parseToolLoopMessages,
  searchDocumentVectors,
  streamRagAnswer,
  streamWorkspaceAgent,
  toCitations,
  type ToolLoopMessage,
} from "@kqa/ai";
import { getModelConfigForTenant } from "@/lib/model-config";
import { resolveAgentHistory } from "../../../lib/chat-agent-request";
import { serverLogger } from "@/server/logger";

/** 结构化错误体：code 机器可读，title 概览，description 具体原因（排查跟踪用）。 */
function jsonError(status: number, code: string, title: string, description: string) {
  return NextResponse.json({ error: { code, title, description } }, { status });
}

/** LLM 调用失败：透出提供商原始错误描述，便于直接定位模型侧问题。 */
function llmError(description: string) {
  return { type: "error", code: "LLM_API_ERROR", title: "LLM API Error", message: description };
}

/** 后端服务错误：透出具体错误信息（已落服务端日志），便于跟踪。 */
function internalError(description: string) {
  return { type: "error", code: "INTERNAL_ERROR", title: "Internal Server Error", message: description };
}

/**
 * POST /api/chat
 * body: { conversationId?: string, message: string, documentIds?: string[], resume?: { turnMessages: unknown } }
 * 响应：text/plain 流（首个 chunk 前先发一行 JSON 元信息：会话和用户消息 ID）；
 * 错误统一为结构化格式：流外 HTTP 响应 { error: { code, title, description } }，
 * 流内 error 事件 { type: "error", code, title, message }。
 */
export async function POST(request: Request) {
  try {
    return await handleChatPost(request);
  } catch (error) {
    // 参数校验、数据库、模型配置等任何未处理的服务端错误都落盘并返回具体信息，便于排查"发送后没有返回"。
    serverLogger.error("[chat] request failed before streaming:", error);
    return jsonError(500, "INTERNAL_ERROR", "Internal Server Error", describeError(error));
  }
}

async function handleChatPost(request: Request) {
  const user = await getTenantUser();
  if (!user)
    return jsonError(401, "UNAUTHORIZED", "Unauthorized", "未登录或登录已过期，请重新登录");

  const client = await getSupabaseServerClient();
  const {
    conversationId,
    message,
    documentIds,
    editMessageId,
    client: clientKind,
    resume,
  } = await request.json();
  const isDesktop = clientKind === "desktop";
  const isResume = isDesktop && resume !== undefined;
  if (!isResume && (typeof message !== "string" || !message.trim() || message.length > 20000)) {
    return jsonError(400, "INVALID_REQUEST", "Invalid Request", "message 必须是非空字符串且不超过 20000 字");
  }

  let turnMessages: ToolLoopMessage[] | undefined;
  if (isResume) {
    try {
      turnMessages = parseToolLoopMessages(resume?.turnMessages);
    } catch {
      return jsonError(400, "INVALID_REQUEST", "Invalid Request", "resume.turnMessages 格式无效");
    }
    if (!conversationId) {
      return jsonError(400, "INVALID_REQUEST", "Invalid Request", "续跑必须提供 conversationId");
    }
  }

  if (editMessageId && !conversationId)
    return jsonError(400, "INVALID_REQUEST", "Invalid Request", "编辑消息必须提供 conversationId");

  // 没有会话就新建，标题取问题前 20 字；续跑只使用已经验证归属的会话。
  let convId = conversationId as string | undefined;
  if (convId) {
    if (
      typeof convId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(convId)
    ) {
      return jsonError(400, "INVALID_REQUEST", "Invalid Request", `conversationId 格式无效：${String(convId)}`);
    }
    const conversation = await result(
      client
        .from("conversations")
        .select("id")
        .eq("id", convId)
        .eq("owner_id", user.sub)
        .maybeSingle(),
    );
    if (!conversation)
      return jsonError(404, "CONVERSATION_NOT_FOUND", "Conversation Not Found", `对话不存在或无权访问：${convId}`);
  }

  if (!convId && !isResume) {
    const conv = await result(
      client
        .from("conversations")
        .insert({ owner_id: user.sub, title: message.slice(0, 20) })
        .select("id")
        .single(),
    );
    if (!conv) throw new Error("无法创建对话");
    convId = conv.id;
  }

  if (
    editMessageId &&
    (!convId || typeof editMessageId !== "string" || !/^[0-9a-f-]{36}$/i.test(editMessageId))
  ) {
    return jsonError(400, "INVALID_REQUEST", "Invalid Request", `editMessageId 格式无效：${String(editMessageId)}`);
  }
  const original = editMessageId
    ? await result(
        client
          .from("messages")
          .select("id,created_at,role")
          .eq("id", editMessageId)
          .eq("conversation_id", convId)
          .maybeSingle(),
      )
    : null;
  if (editMessageId && original?.role !== "user")
    return jsonError(404, "MESSAGE_NOT_FOUND", "Message Not Found", `消息不存在或无权访问：${editMessageId}`);
  let replacementMessageId: string | undefined;
  if (original) {
    const next = await result(
      client
        .from("messages")
        .select("id,role,created_at")
        .eq("conversation_id", convId)
        .gt("created_at", original.created_at)
        .order("created_at")
        .limit(1),
    );
    if (next?.[0]?.role === "assistant") replacementMessageId = next[0].id;
  }

  let userMessage: { id: string } | null | undefined;
  if (!isResume) {
    userMessage = original
      ? await result(
          client
            .from("messages")
            .update({ content: message })
            .eq("id", original.id)
            .eq("conversation_id", convId)
            .select("id")
            .single(),
        )
      : await result(
          client
            .from("messages")
            .insert({ conversation_id: convId, role: "user", content: message })
            .select("id")
            .single(),
        );
  }

  let agentHistory: Array<{ role: string; content: string }> = [];
  let agentUserMessage: string | undefined;
  if (isDesktop) {
    const dbMessages =
      (await result(
        client
          .from("messages")
          .select("id,role,content")
          .eq("conversation_id", convId)
          .order("created_at"),
      )) ?? [];
    if (isResume) {
      if (editMessageId && original) {
        userMessage = { id: original.id };
      } else {
        for (let index = dbMessages.length - 1; index >= 0; index -= 1) {
          if (dbMessages[index].role === "user") {
            userMessage = { id: dbMessages[index].id };
            break;
          }
        }
      }
      if (!userMessage) return jsonError(400, "INVALID_REQUEST", "Invalid Request", "resume.turnMessages 格式无效");
    }
    ({ history: agentHistory, userMessage: agentUserMessage } = resolveAgentHistory(
      dbMessages,
      isResume,
      editMessageId,
      message,
    ));
  }
  if (!userMessage) throw new Error("无法保存消息");

  const requestedDocumentIds = Array.isArray(documentIds)
    ? documentIds
        .filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))
        .slice(0, 50)
    : [];
  const permittedDocumentIds = requestedDocumentIds.length
    ? (
        (await result(
          client
            .from("documents")
            .select("id")
            .eq("tenant_id", user.tenantId)
            .is("deleted_at", null)
            .eq("status", "ready")
            .in("id", requestedDocumentIds),
        )) ?? []
      ).map((document) => document.id)
    : [];
  const config = await getModelConfigForTenant(user.tenantId);
  const abort = new AbortController();
  const cancel = () => abort.abort();
  request.signal.addEventListener("abort", cancel, { once: true });
  if (request.signal.aborted) cancel();
  const metaLine = JSON.stringify({ conversationId: convId, userMessageId: userMessage.id }) + "\n";
  const encoder = new TextEncoder();
  const finalConvId = convId;

  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      serverLogger.info(
        `[chat] stream start conversationId=${convId} desktop=${isDesktop} resume=${isResume} emailTools=${hasLocalSmtp()}`,
      );
      controller.enqueue(encoder.encode(metaLine));
      try {
        if (isDesktop) {
          for await (const event of streamWorkspaceAgent({
            model: createChatModel(config, true),
            history: agentHistory,
            userMessage: agentUserMessage,
            turnMessages,
            // 邮件工具仅本地环境（配置了 SMTP）下发；线上模型不可见。
            emailToolsEnabled: hasLocalSmtp(),
            findTeamUser: (query) => findTeamUsers(client, user.tenantId, query),
            searchKnowledge: async (query) => {
              const results = await searchDocumentVectors(
                client,
                query,
                user.tenantId,
                config,
                documentIds === undefined ? null : permittedDocumentIds,
              );
              return {
                context:
                  results
                    .map(([document], index) => `[资料${index + 1}] ${document.pageContent}`)
                    .join("\n\n") || "未找到相关内容",
                citations: toCitations(results),
              };
            },
            signal: abort.signal,
          })) {
            abort.signal.throwIfAborted();
            if (event.type === "done") {
              // Editing keeps the existing assistant message ID and position.
              const answerData = { content: event.content, citations: event.citations };
              await result(
                replacementMessageId
                  ? client
                      .from("messages")
                      .update(answerData)
                      .eq("id", replacementMessageId)
                      .eq("conversation_id", finalConvId)
                  : client
                      .from("messages")
                      .insert({ conversation_id: finalConvId, role: "assistant", ...answerData }),
              );
              break;
            }
            controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
            if (event.type === "client_tool_call") break;
          }
        } else {
          const { stream, citations } = await streamRagAnswer(
            message,
            user.tenantId,
            config,
            documentIds === undefined ? null : permittedDocumentIds,
            client,
            abort.signal,
          );
          let full = "";
          for await (const chunk of stream) {
            abort.signal.throwIfAborted();
            full += chunk;
            controller.enqueue(
              encoder.encode(JSON.stringify({ type: "delta", content: chunk }) + "\n"),
            );
          }
          abort.signal.throwIfAborted();
          // Editing keeps the existing assistant message ID and position.
          const answerData = { content: full, citations };
          await result(
            replacementMessageId
              ? client
                  .from("messages")
                  .update(answerData)
                  .eq("id", replacementMessageId)
                  .eq("conversation_id", finalConvId)
              : client
                  .from("messages")
                  .insert({ conversation_id: finalConvId, role: "assistant", ...answerData }),
          );
        }
      } catch (err) {
        if (abort.signal.aborted) {
          serverLogger.info(`[chat] stream aborted by client conversationId=${finalConvId}`);
          return;
        }
        serverLogger.error(`[chat] stream error conversationId=${finalConvId}:`, err);
        // LLM 调用失败透出提供商原始描述；其余后端错误透出具体信息，均已在上方落盘。
        const event = isLlmApiError(err)
          ? llmError(describeError(err))
          : internalError(describeError(err));
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        controller.close();
        return;
      } finally {
        request.signal.removeEventListener("abort", cancel);
      }
      controller.close();
    },
    cancel() {
      cancel();
    },
  });

  return new Response(readable, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
  });
}
