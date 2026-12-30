"use client";
/* eslint-disable react-hooks/refs -- renderIds/liveRenderId intentionally keep optimistic message keys stable during render across server reconciliation. */
import { useI18n } from "@kqa/i18n";
import type { ToolLoopMessage } from "@kqa/ai";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageScroller, useMessageScroller } from "@shadcn/react/message-scroller";
import { TooltipHint } from "@kqa/ui/components/tooltip";
import { Skeleton } from "@kqa/ui/components/skeleton";
import { toast } from "@kqa/ui/components/sonner";
import { Button } from "@kqa/ui/components/button";
import { Textarea } from "@kqa/ui/components/textarea";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@kqa/ui/components/input-group";
import {
  ArrowDown,
  Pencil,
  Square,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  FileText,
  Loader2,
  Mic,
  Plus,
  Save,
  Sparkles,
  User as UserIcon,
} from "lucide-react";
import styles from "./thinking.module.css";
import { MessageMarkdown } from "@/components/chat/message-markdown";
import { CitationPanel, type CitationChunk } from "@/components/documents/document-preview";
import { formatMessageTime } from "@/lib/utils";
import { ModelSelector } from "@/components/chat/model-selector";
import {
  KnowledgeBaseSelector,
  type KnowledgeBaseDocument,
} from "@/components/chat/knowledge-base-selector";
import { usePermission } from "@/components/tenant-role";
import { ACCEPT_STRING, useDocumentUpload } from "@/components/documents/use-document-upload";
import { useChatStore } from "@/stores/chat-store";
import { useSidebar } from "@kqa/ui/components/sidebar";
import { cn } from "@kqa/ui/lib/utils";
import { getDesktopBridge, useIsDesktop } from "@/lib/use-desktop";
import { ExportChatDialog } from "@/components/chat/export-chat-dialog";
import { ChatToolSteps } from "@/components/chat/chat-tool-steps";
import { SyncDocumentsCard } from "@/components/chat/sync-documents-card";
import {
  SystemDictationDialog,
  type DictationGuideReason,
} from "@/components/chat/system-dictation-dialog";
import {
  readChatNdjsonStream,
  type ClientToolCallEvent,
  type ToolStepEvent,
} from "@/lib/chat-stream";
import {
  buildCancelledToolResult,
  buildWorkspaceToolResult,
  executeReadOnlyWorkspaceTool,
  isReadOnlyWorkspaceTool,
  resolveSendSummaryEmailCall,
  type SendSummaryEmailDraft,
} from "@/lib/chat-workspace-tools";
import { SendSummaryEmailDialog } from "@/components/chat/send-summary-email-dialog";
import { useSpeechRecognition } from "@/lib/use-speech-recognition";
import { joinTranscript, replaceLastVoiceSegment } from "@/lib/speech-transcript";
import { isPermissionError, shouldShowDictationGuide } from "@/lib/os-dictation";
import type { ExportScope } from "@/lib/chat-export";
import type { DesktopChatExportFormat } from "@/types/desktop";
interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  citations?: CitationChunk[] | null;
}
interface PendingMessage {
  id: string;
  role: "user";
  content: string;
  conversationId: string | null;
  serverMessageId?: string;
}
interface ModelSettings {
  llmModel: string;
}
/** 点击引用来源时暂存的预览状态：整条消息的 citations + 选中的文档 */
interface ActiveCitation {
  citations: CitationChunk[];
  documentId: string;
  revision: number;
}
interface ExportDialogState {
  open: boolean;
  token: number;
  conversationId: string | null;
  answerId?: string;
  initialScope?: ExportScope;
  format?: DesktopChatExportFormat;
  title?: string;
  draft?: string;
  toolCallId?: string;
}
interface SyncConfirmationState {
  token: number;
  workspaceName?: string;
  documentCount?: number;
  syncing: boolean;
}
interface SendEmailDialogState {
  token: number;
  draft: SendSummaryEmailDraft;
  sending: boolean;
}
const EXPORT_FORMATS = new Set<DesktopChatExportFormat>([
  "docx",
  "pdf",
  "md",
  "txt",
  "html",
  "xlsx",
]);
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 800;
const PANEL_WIDTH_STORAGE_KEY = "kqa.citation-panel-width";
function readStoredPanelWidth() {
  if (typeof window === "undefined") return PANEL_MAX_WIDTH;
  const saved = Number(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY));
  return Number.isFinite(saved)
    ? Math.min(Math.max(saved, PANEL_MIN_WIDTH), PANEL_MAX_WIDTH)
    : PANEL_MAX_WIDTH;
}
export default function ChatPage() {
  return (
    <Suspense fallback={<ChatHistorySkeleton />}>
      <ChatContent />
    </Suspense>
  );
}
function ChatContent() {
  const { t, locale } = useI18n();
  const canUpload = usePermission("documents.upload");
  const searchParams = useSearchParams();
  const activeConversationId = searchParams.get("id");
  const { setActiveConversation, streaming, setStreaming } = useChatStore();
  useEffect(() => {
    setActiveConversation(activeConversationId);
  }, [activeConversationId, setActiveConversation]);
  // 切换会话时收起文档预览面板
  function openCitationPanel(citations: CitationChunk[], documentId: string) {
    setActiveCitations((previous) => ({
      citations,
      documentId,
      revision: (previous?.revision ?? 0) + 1,
    }));
  }
  function handlePanelResize(clientX: number) {
    const next = Math.min(Math.max(window.innerWidth - clientX, PANEL_MIN_WIDTH), PANEL_MAX_WIDTH);
    setPanelWidth(Math.round(next));
  }
  function handlePanelResizeEnd() {
    try {
      window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(panelWidth));
    } catch {
      // localStorage 不可用时忽略
    }
  }
  const abortRequest = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      abortRequest.current?.abort();
    },
    [],
  );
  const [input, setInput] = useState("");
  const [liveAnswer, setLiveAnswer] = useState("");
  const renderIds = useRef(new Map<string, string>());
  const liveRenderId = useRef("live-answer");
  const [editingTurn, setEditingTurn] = useState<{
    questionId: string;
    answerId?: string;
    content: string;
  } | null>(null);
  const [highlightedAnswer, setHighlightedAnswer] = useState<{
    ids: string[];
    revision: number;
  } | null>(null);
  useEffect(() => {
    if (!highlightedAnswer) return;
    const timer = window.setTimeout(() => setHighlightedAnswer(null), 3000);
    return () => window.clearTimeout(timer);
  }, [highlightedAnswer]);
  const [pendingMessages, setPendingMessages] = useState<PendingMessage[]>([]);
  const [settledMessageAnchor, setSettledMessageAnchor] = useState<{
    id: string;
    conversationId: string;
  } | null>(null);
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedKnowledgeBaseIds, setSelectedKnowledgeBaseIds] = useState<string[]>([]);
  const [activeCitations, setActiveCitations] = useState<ActiveCitation | null>(null);
  const isDesktop = useIsDesktop();
  const [toolSteps, setToolSteps] = useState<ToolStepEvent[]>([]);
  const [syncConfirmation, setSyncConfirmation] = useState<SyncConfirmationState | null>(null);
  const [sendEmailDialog, setSendEmailDialog] = useState<SendEmailDialogState | null>(null);
  const [exportDialog, setExportDialog] = useState<ExportDialogState>({
    open: false,
    token: 0,
    conversationId: null,
  });
  const exportDialogToken = useRef(0);
  const toolInteractionToken = useRef(0);
  const streamConversationId = useRef(activeConversationId);
  const pendingSyncConfirmation = useRef<{
    token: number;
    settle: (confirmed: boolean) => void;
  } | null>(null);
  const pendingSendEmail = useRef<{
    token: number;
    settle: (values: { to: string; subject: string; content: string } | null) => void;
  } | null>(null);
  const pendingExportTool = useRef<{
    token: number;
    call: ClientToolCallEvent;
    settle: (result: ToolLoopMessage) => void;
  } | null>(null);
  const [exportDialogOwner, setExportDialogOwner] = useState(activeConversationId);
  if (exportDialogOwner !== activeConversationId) {
    setExportDialogOwner(activeConversationId);
    const isOwnToolConversation =
      streaming && exportDialog.toolCallId && activeConversationId === streamConversationId.current;
    if (!isOwnToolConversation) {
      setExportDialog((prev) => ({ ...prev, open: false }));
    }
  }
  useEffect(() => {
    setActiveCitations(null);
    if (activeConversationId === streamConversationId.current) return;
    if (abortRequest.current && getDesktopBridge()) abortRequest.current.abort();
    if (!pendingSyncConfirmation.current && !pendingExportTool.current && !pendingSendEmail.current)
      return;
    abortRequest.current?.abort();
    pendingSyncConfirmation.current?.settle(false);
    pendingSendEmail.current?.settle(null);
    setSendEmailDialog(null);
    const pending = pendingExportTool.current;
    if (pending) pending.settle(buildCancelledToolResult(pending.call));
  }, [activeConversationId]);

  function showExportDialog(values: Omit<ExportDialogState, "open" | "token">) {
    if (!values.toolCallId && (pendingSyncConfirmation.current || pendingExportTool.current)) {
      abortRequest.current?.abort();
      pendingSyncConfirmation.current?.settle(false);
      const pending = pendingExportTool.current;
      if (pending) cancelExportTool(pending.token);
    }
    const token = ++exportDialogToken.current;
    setExportDialog({ ...values, open: true, token });
    return token;
  }

  function completeExportTool(token: number, saved: { fileName: string; filePath: string }) {
    const pending = pendingExportTool.current;
    if (!pending || pending.token !== token) return;
    pending.settle(buildWorkspaceToolResult(pending.call, { ok: true, ...saved }));
  }

  function cancelExportTool(token: number) {
    const pending = pendingExportTool.current;
    if (!pending || pending.token !== token) return;
    setExportDialog((current) => (current.token === token ? { ...current, open: false } : current));
    pending.settle(buildCancelledToolResult(pending.call));
  }

  const [panelWidth, setPanelWidth] = useState(readStoredPanelWidth);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const { upload, tasks: uploadTasks, error: uploadError } = useDocumentUpload();
  const voiceBaseInputRef = useRef("");
  const liveVoiceRef = useRef("");
  const [dictationGuide, setDictationGuide] = useState<DictationGuideReason | null>(null);
  const speech = useSpeechRecognition({
    lang: locale,
    disabled: streaming,
    onLiveTranscript: (voiceText) => {
      setInput((current) => {
        const previous = liveVoiceRef.current;
        const next = previous
          ? replaceLastVoiceSegment(current, previous, voiceText)
          : joinTranscript(voiceBaseInputRef.current, voiceText);
        liveVoiceRef.current = voiceText;
        return next;
      });
    },
    onFinish: async (raw, signal) => {
      const response = await fetch("/api/chat/correct-transcript", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: raw }),
        signal,
      });
      if (!response.ok) throw new Error("transcript correction failed");
      const data = (await response.json()) as { corrected?: string };
      return data.corrected?.trim() || raw;
    },
    onReplace: (raw, corrected) => {
      liveVoiceRef.current = "";
      setInput((current) => replaceLastVoiceSegment(current, raw, corrected));
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    onError: (code) => {
      if (shouldShowDictationGuide(code)) {
        setDictationGuide(isPermissionError(code) ? "permission" : "service");
        return;
      }
      const message =
        code === "no-speech"
          ? t("未识别到语音，请再试一次")
          : code === "correction-failed"
            ? t("语音纠错失败，已保留原文")
            : t("语音识别启动失败，请稍后重试");
      toast.error(message);
    },
  });
  useEffect(() => {
    let animationFrame = 0;
    const focusInput = () => {
      cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(() => inputRef.current?.focus());
    };
    window.addEventListener("kqa:new-conversation", focusInput);
    if (!activeConversationId) focusInput();
    return () => {
      cancelAnimationFrame(animationFrame);
      window.removeEventListener("kqa:new-conversation", focusInput);
    };
  }, [activeConversationId]);
  const { data: modelSettings } = useQuery<ModelSettings>({
    queryKey: ["chat-model"],
    queryFn: () => fetch("/api/settings").then((response) => response.json()),
  });
  const { data: knowledgeBaseDocuments = [] } = useQuery<KnowledgeBaseDocument[]>({
    queryKey: ["documents"],
    queryFn: () => fetch("/api/documents").then((response) => response.json()),
  });
  const availableModels = useMemo(
    () => [
      {
        value: modelSettings?.llmModel || "default",
        label: modelSettings?.llmModel || t("默认模型"),
      },
    ],
    [modelSettings?.llmModel, locale],
  );
  const activeModel = availableModels.some((model) => model.value === selectedModel)
    ? selectedModel
    : availableModels[0].value;
  const {
    data: history = [],
    isLoading: isHistoryLoading,
    error: historyError,
  } = useQuery<Message[]>({
    queryKey: ["messages", activeConversationId],
    queryFn: () =>
      fetch(`/api/conversations/${activeConversationId}/messages`).then(async (r) => {
        if (!r.ok) throw new Error(t("加载对话失败"));
        return r.json();
      }),
    enabled: !!activeConversationId,
  });
  // 同一条用户消息一旦已从服务端历史中读到，就用服务端版本替换本地占位，避免重复。
  const visibleHistory = useMemo(() => {
    const hidden = new Set<string>();
    for (const pending of pendingMessages) {
      if (!pending.serverMessageId) continue;
      hidden.add(pending.serverMessageId);
      const index = history.findIndex((item) => item.id === pending.serverMessageId);
      if (index >= 0 && history[index + 1]?.role === "assistant") hidden.add(history[index + 1].id);
    }
    const items = history.filter((message) => !hidden.has(message.id));
    if (!editingTurn) return items;
    return items.flatMap((message): Message[] => {
      if (message.id === editingTurn.questionId) {
        const edited = { ...message, content: editingTurn.content };
        return editingTurn.answerId
          ? [edited]
          : [edited, { id: "live", role: "assistant", content: liveAnswer }];
      }
      if (message.id === editingTurn.answerId)
        return [{ ...message, content: liveAnswer, citations: null }];
      return [message];
    });
  }, [history, pendingMessages, editingTurn, liveAnswer]);
  const visiblePendingMessages = pendingMessages.filter(
    (pending) => !pending.conversationId || pending.conversationId === activeConversationId,
  );
  const hasVisibleMessages = visibleHistory.length > 0 || visiblePendingMessages.length > 0;
  async function send(editedContent?: string, editMessageId?: string) {
    const message = (editedContent ?? input).trim();
    if (!message || streaming) return;
    speech.cancel();
    const abort = new AbortController();
    abortRequest.current = abort;
    const pendingId = `pending-${createPendingMessageId()}`;
    liveRenderId.current = `${pendingId}-answer`;
    const requestConversationId = activeConversationId;
    streamConversationId.current = requestConversationId;
    setSettledMessageAnchor(null);
    setInput("");
    if (editMessageId) setActiveCitations(null);
    if (editMessageId) {
      const index = history.findIndex((item) => item.id === editMessageId);
      const answer = history[index + 1];
      setEditingTurn({
        questionId: editMessageId,
        answerId: answer?.role === "assistant" ? answer.id : undefined,
        content: message,
      });
    }
    // Editing is rendered in place; only new questions append an optimistic bubble.
    if (!editMessageId)
      setPendingMessages((current) => [
        ...current,
        {
          id: pendingId,
          role: "user",
          content: message,
          conversationId: requestConversationId,
          serverMessageId: editMessageId,
        },
      ]);
    setStreaming(true);
    setLiveAnswer("");
    setToolSteps([]);
    setSyncConfirmation(null);
    setSendEmailDialog(null);
    let resolvedConversationId = requestConversationId;
    let resolvedUserMessageId = editMessageId;
    try {
      const bridge = getDesktopBridge();
      // 桌面端：把聊天请求的关键节点写入桌面日志文件，出错后可对照时间线排查。
      const desktopLog = (level: "info" | "warn" | "error", text: string) =>
        bridge?.log?.(level, text);
      let exportOnly = false;
      let answer = "";
      let exportDraft = "";
      // 流式 delta 每个 chunk 都触发全量 markdown 重渲染，节流到每 50ms 合并一次；
      // 流结束（含出错/中断）时在 finally 里强制 flush 尾巴，避免最后一段延迟显示。
      const LIVE_ANSWER_THROTTLE_MS = 50;
      let liveAnswerFlushTimer: number | null = null;
      const flushLiveAnswer = () => {
        liveAnswerFlushTimer = null;
        setLiveAnswer(answer);
      };
      const scheduleLiveAnswer = () => {
        if (liveAnswerFlushTimer !== null) return;
        liveAnswerFlushTimer = window.setTimeout(flushLiveAnswer, LIVE_ANSWER_THROTTLE_MS);
      };
      let nextToolStepIndex = 0;
      const clientToolStepIndexes = new Map<string, number>();
      const appendToolStep = (event: ToolStepEvent) => {
        const index = nextToolStepIndex++;
        setToolSteps((current) => {
          const next = [...current];
          next[index] = event;
          return next;
        });
        return index;
      };
      const updateClientToolStep = (
        call: ClientToolCallEvent,
        update: Partial<Omit<ToolStepEvent, "name">>,
      ) => {
        const index = clientToolStepIndexes.get(call.toolCallId);
        if (index === undefined) return;
        setToolSteps((current) => {
          const step = current[index];
          if (!step) return current;
          const next = [...current];
          next[index] = { ...step, ...update };
          return next;
        });
      };

      async function runChatRequest(
        body: Record<string, unknown>,
      ): Promise<ClientToolCallEvent | null> {
        desktopLog(
          "info",
          `[chat] request start conversationId=${typeof body.conversationId === "string" ? body.conversationId : "new"}`,
        );
        const res = await fetch("/api/chat", {
          method: "POST",
          signal: abort.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok || !res.body) {
          const data = await res.json().catch(() => null);
          desktopLog("error", `[chat] HTTP ${res.status}: ${JSON.stringify(data) ?? "empty body"}`);
          const description =
            data?.error?.description ??
            (typeof data?.error === "string" ? data.error : null) ??
            t("发送失败，请稍后重试");
          throw new Error(description);
        }
        let pendingCall: ClientToolCallEvent | null = null;
        try {
          await readChatNdjsonStream(res.body, {
            errorFallbackMessage: t("发送失败，请稍后重试"),
            onMeta: (meta) => {
              exportOnly = meta.exportOnly === true;
              if (exportOnly) {
                // 导出指令未落库：仅移除乐观用户气泡并渲染导出确认卡片。
                setPendingMessages((current) =>
                  current.filter((pending) => pending.id !== pendingId),
                );
                return;
              }
              if (!meta.conversationId || !meta.userMessageId) return;
              desktopLog("info", `[chat] stream meta conversationId=${meta.conversationId}`);
              const metaConvId = meta.conversationId;
              const metaUserMessageId = meta.userMessageId;
              resolvedConversationId = metaConvId;
              streamConversationId.current = metaConvId;
              resolvedUserMessageId = metaUserMessageId;
              if (!editMessageId) renderIds.current.set(metaUserMessageId, pendingId);
              if (editMessageId)
                void queryClient.invalidateQueries({ queryKey: ["messages", metaConvId] });
              setPendingMessages((current) =>
                current.map((pending) =>
                  pending.id === pendingId
                    ? {
                        ...pending,
                        conversationId: metaConvId,
                        serverMessageId: metaUserMessageId,
                      }
                    : pending,
                ),
              );
              if (!requestConversationId) {
                window.history.replaceState(null, "", `/chat?id=${encodeURIComponent(metaConvId)}`);
                setActiveConversation(metaConvId);
              }
            },
            onExportDelta: (chunk) => {
              exportDraft += chunk;
              answer += chunk;
              scheduleLiveAnswer();
            },
            onExportRequest: (event) => {
              showExportDialog({
                conversationId: event.conversationId,
                initialScope: event.hasDraft ? "summary" : "conversation",
                format: event.format,
                title: event.title,
                draft: event.hasDraft && exportDraft.trim() ? exportDraft : undefined,
              });
            },
            onDelta: (chunk) => {
              answer += chunk;
              scheduleLiveAnswer();
            },
            onToolStep: (event) => {
              appendToolStep(event);
            },
            onClientToolCall: (event) => {
              if (pendingCall) return;
              pendingCall = event;
              clientToolStepIndexes.set(
                event.toolCallId,
                appendToolStep({ name: event.name, status: "running" }),
              );
            },
          });
        } finally {
          if (liveAnswerFlushTimer !== null) {
            window.clearTimeout(liveAnswerFlushTimer);
            liveAnswerFlushTimer = null;
            setLiveAnswer(answer);
          }
        }
        return pendingCall;
      }

      async function resolveClientToolCall(
        pendingCall: ClientToolCallEvent,
      ): Promise<ToolLoopMessage> {
        // 邮件发送不依赖桌面 bridge：在 bridge 判空前处理。
        if (pendingCall.name === "send_conversation_summary") {
          let result: string;
          try {
            result = await resolveSendSummaryEmailCall(pendingCall, {
              conversationId: resolvedConversationId ?? "",
              triggerMessage: message,
              confirm: (draft) =>
                new Promise((resolve) => {
                  const token = ++toolInteractionToken.current;
                  const settle = (values: { to: string; subject: string; content: string } | null) => {
                    if (pendingSendEmail.current?.token !== token) return;
                    pendingSendEmail.current = null;
                    abort.signal.removeEventListener("abort", onAbort);
                    setSendEmailDialog((current) =>
                      current?.token === token
                        ? values
                          ? { ...current, sending: true }
                          : null
                        : current,
                    );
                    resolve(values);
                  };
                  const onAbort = () => settle(null);
                  pendingSendEmail.current = { token, settle };
                  abort.signal.addEventListener("abort", onAbort, { once: true });
                  setSendEmailDialog({ token, draft, sending: false });
                  if (abort.signal.aborted) onAbort();
                }),
              send: async (input) => {
                const res = await fetch("/api/email/send", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(input),
                });
                const data = await res.json().catch(() => null);
                if (!res.ok) {
                  throw new Error(data?.error?.description ?? t("发送失败，请稍后重试"));
                }
                return data;
              },
            });
          } finally {
            // 无论发送成功、失败还是请求被中止，都必须清掉弹窗，避免卡在"发送中"。
            setSendEmailDialog(null);
          }
          return buildWorkspaceToolResult(pendingCall, JSON.parse(result));
        }

        if (!bridge) throw new Error("本地工作空间工具仅在桌面客户端可用");
        if (isReadOnlyWorkspaceTool(pendingCall.name)) {
          const result = await executeReadOnlyWorkspaceTool(bridge, pendingCall);
          abort.signal.throwIfAborted();
          return buildWorkspaceToolResult(pendingCall, JSON.parse(result));
        }

        if (pendingCall.name === "sync_documents") {
          const workspaceId = pendingCall.args.workspaceId;
          const documentIds = pendingCall.args.documentIds;
          if (typeof workspaceId !== "string" || !workspaceId.trim()) {
            throw new Error("sync_documents 需要有效的 workspaceId");
          }
          if (
            documentIds !== undefined &&
            (!Array.isArray(documentIds) || documentIds.some((id) => typeof id !== "string" || !id))
          ) {
            throw new Error("sync_documents 的 documentIds 必须是字符串数组");
          }
          const workspaces = await bridge.workspaces.list();
          abort.signal.throwIfAborted();
          const workspace = workspaces.find((item) => item.id === workspaceId);
          if (!workspace) return buildCancelledToolResult(pendingCall);

          const token = ++toolInteractionToken.current;
          const confirmed = await new Promise<boolean>((resolve) => {
            const settle = (value: boolean) => {
              if (pendingSyncConfirmation.current?.token !== token) return;
              pendingSyncConfirmation.current = null;
              abort.signal.removeEventListener("abort", onAbort);
              setSyncConfirmation((current) => {
                if (current?.token !== token) return current;
                return value ? { ...current, syncing: true } : null;
              });
              resolve(value);
            };
            const onAbort = () => settle(false);
            pendingSyncConfirmation.current = { token, settle };
            abort.signal.addEventListener("abort", onAbort, { once: true });
            setSyncConfirmation({
              token,
              workspaceName: workspace.name,
              documentCount: documentIds?.length,
              syncing: false,
            });
            if (abort.signal.aborted) onAbort();
          });
          if (!confirmed) return buildCancelledToolResult(pendingCall);
          abort.signal.throwIfAborted();

          let unsubscribe: (() => void) | undefined;
          try {
            unsubscribe = bridge.workspaces.onSyncProgress((event) => {
              if (event.workspaceId !== workspaceId) return;
              const { completed, total, currentFilename } = event.progress;
              updateClientToolStep(pendingCall, {
                summary: `${completed}/${total} ${currentFilename}`.trim(),
              });
            });
            const result = await bridge.workspaces.sync(
              workspaceId,
              documentIds ? { documentIds } : undefined,
            );
            abort.signal.throwIfAborted();
            return buildWorkspaceToolResult(pendingCall, result);
          } finally {
            unsubscribe?.();
            setSyncConfirmation((current) => (current?.token === token ? null : current));
          }
        }

        if (pendingCall.name === "export_workspace_document") {
          const { format, title, scope, content } = pendingCall.args;
          if (
            typeof format !== "string" ||
            !EXPORT_FORMATS.has(format as DesktopChatExportFormat) ||
            typeof title !== "string" ||
            !title.trim() ||
            (scope !== "conversation" && scope !== "summary") ||
            (content !== undefined && typeof content !== "string")
          ) {
            throw new Error("export_workspace_document 参数无效");
          }
          return await new Promise<ToolLoopMessage>((resolve) => {
            const token = showExportDialog({
              conversationId: resolvedConversationId,
              initialScope: scope,
              format: format as DesktopChatExportFormat,
              title,
              draft: content,
              toolCallId: pendingCall.toolCallId,
            });
            const settle = (result: ToolLoopMessage) => {
              if (pendingExportTool.current?.token !== token) return;
              pendingExportTool.current = null;
              abort.signal.removeEventListener("abort", onAbort);
              resolve(result);
            };
            const onAbort = () => cancelExportTool(token);
            pendingExportTool.current = { token, call: pendingCall, settle };
            abort.signal.addEventListener("abort", onAbort, { once: true });
            if (abort.signal.aborted) onAbort();
          });
        }

        return buildWorkspaceToolResult(pendingCall, {
          ok: false,
          error: `不支持的本地工具：${pendingCall.name}`,
        });
      }

      let requestBody: Record<string, unknown> = {
        editMessageId,
        conversationId: requestConversationId,
        message,
        client: bridge ? "desktop" : undefined,
        // 未指定文档时省略筛选，检索全部可访问知识；空数组会让后端跳过召回。
        documentIds: selectedKnowledgeBaseIds.length ? selectedKnowledgeBaseIds : undefined,
      };
      for (;;) {
        const pendingCall = await runChatRequest(requestBody);
        if (!pendingCall) break;
        abort.signal.throwIfAborted();
        let toolResult: ToolLoopMessage;
        try {
          toolResult = await resolveClientToolCall(pendingCall);
        } catch (error) {
          if (abort.signal.aborted) throw error;
          toolResult = buildWorkspaceToolResult(pendingCall, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          updateClientToolStep(pendingCall, { status: "done" });
        }
        abort.signal.throwIfAborted();
        if (!resolvedConversationId) throw new Error("工具续跑缺少会话 ID");
        const turnMessages = [...pendingCall.turnMessages, toolResult];
        requestBody = {
          conversationId: resolvedConversationId,
          editMessageId,
          client: "desktop",
          documentIds: selectedKnowledgeBaseIds.length ? selectedKnowledgeBaseIds : undefined,
          resume: { turnMessages },
        };
      }
      if (resolvedConversationId && !exportOnly) {
        // 等历史记录已落库并重新取得后再移除占位，消息区不会在请求末尾闪空。
        await queryClient.invalidateQueries({
          queryKey: ["messages", resolvedConversationId],
        });
        const updated =
          queryClient.getQueryData<Message[]>(["messages", resolvedConversationId]) ?? [];
        const index = updated.findIndex((item) => item.id === resolvedUserMessageId);
        const replacement = index >= 0 ? updated[index + 1] : undefined;
        if (replacement?.role === "assistant") {
          if (!editMessageId) renderIds.current.set(replacement.id, liveRenderId.current);
          setSettledMessageAnchor({
            id: resolvedUserMessageId ?? replacement.id,
            conversationId: resolvedConversationId,
          });
          if (editMessageId)
            setHighlightedAnswer((previous) => ({
              ids: [editMessageId, replacement.id],
              revision: (previous?.revision ?? 0) + 1,
            }));
        } else if (resolvedUserMessageId) {
          setSettledMessageAnchor({
            id: resolvedUserMessageId,
            conversationId: resolvedConversationId,
          });
        }
      }
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setPendingMessages((current) => current.filter((pending) => pending.id !== pendingId));
    } catch (error) {
      getDesktopBridge()?.log?.(
        "error",
        `[chat] send failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (!abort.signal.aborted)
        toast.error(
          t(
            error instanceof Error && error.message !== "network error"
              ? error.message
              : "发送失败，请稍后重试",
          ),
        );
      if (resolvedConversationId) {
        await queryClient.invalidateQueries({ queryKey: ["messages", resolvedConversationId] });
        if (resolvedUserMessageId)
          setSettledMessageAnchor({
            id: resolvedUserMessageId,
            conversationId: resolvedConversationId,
          });
      }
      // Keep the optimistic anchor until its persisted replacement has loaded.
      setPendingMessages((current) => current.filter((pending) => pending.id !== pendingId));
    } finally {
      pendingSyncConfirmation.current?.settle(false);
      const pendingExport = pendingExportTool.current;
      if (pendingExport) cancelExportTool(pendingExport.token);
      setSyncConfirmation(null);
      setExportDialog((current) => (current.toolCallId ? { ...current, open: false } : current));
      if (abortRequest.current === abort) abortRequest.current = null;
      setStreaming(false);
      setLiveAnswer("");
      setToolSteps([]);
      setEditingTurn(null);
    }
  }
  return (
    <div className="chat-page flex h-[calc(100dvh-4rem)] flex-col overflow-hidden md:h-dvh">
      <MobileNewConversationButton />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <MessageScroller.Provider
            key={activeConversationId ?? "new"}
            autoScroll={false}
            defaultScrollPosition="end"
            scrollPreviousItemPeek={0}
          >
            <ScrollToSentMessage
              messageId={
                streaming && editingTurn
                  ? (renderIds.current.get(editingTurn.questionId) ?? editingTurn.questionId)
                  : (visiblePendingMessages.at(-1)?.id ??
                    (settledMessageAnchor?.conversationId === activeConversationId
                      ? (renderIds.current.get(settledMessageAnchor.id) ?? settledMessageAnchor.id)
                      : undefined))
              }
              align="start"
              revision={editingTurn ? 0 : highlightedAnswer?.revision}
            />
            <MessageScroller.Root className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              <MessageScroller.Viewport
                id="chat-messages"
                className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-8 sm:px-10"
                aria-label={t("问答消息")}
              >
                <MessageScroller.Content
                  className="mx-auto flex w-full max-w-3xl flex-col gap-7"
                  aria-busy={streaming}
                >
                  {historyError && (
                    <p role="alert" className="text-center text-sm text-destructive">
                      {t("无法加载对话，可能已被删除或暂时不可用。")}
                    </p>
                  )}
                  {/* 骨架屏只在没有其他内容可展示时出现，避免新会话首条消息回复期间闪烁。
                      渲染在滚动区之外的遮罩层，而不是滚动条目：否则骨架会耗尽滚动器
                      一次性的默认定位，导致对话消息到达时无法滚动到最后一条。 */}
                  {!historyError && !isHistoryLoading && !hasVisibleMessages && !streaming && (
                    <MessageScroller.Item messageId="empty-state">
                      <div className="flex min-h-[50vh] flex-col items-center justify-center pb-20 text-center">
                        <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-card text-primary shadow-sm">
                          <Sparkles className="size-5" />
                        </div>
                        <p className="text-base font-medium text-foreground">
                          {t("从知识库开始一场对话")}
                        </p>
                        <p className="mt-1.5 text-sm text-muted-foreground">
                          {t("上传文档后，向我提问即可获得基于资料的回答")}
                        </p>
                      </div>
                    </MessageScroller.Item>
                  )}
                  {(!isHistoryLoading || visiblePendingMessages.length > 0) &&
                    (
                      [
                        ...visibleHistory,
                        ...visiblePendingMessages,
                        ...(streaming && !editingTurn
                          ? [{ id: "live", role: "assistant" as const, content: liveAnswer }]
                          : []),
                      ] as Message[]
                    ).map((message) => {
                      const showToolActivity =
                        streaming &&
                        (message.id === "live" || message.id === editingTurn?.answerId);
                      return (
                        <MessageScroller.Item
                          key={
                            message.id === "live"
                              ? liveRenderId.current
                              : (renderIds.current.get(message.id) ?? message.id)
                          }
                          messageId={
                            message.id === "live"
                              ? liveRenderId.current
                              : (renderIds.current.get(message.id) ?? message.id)
                          }
                          scrollAnchor={message.role === "user"}
                        >
                          {showToolActivity && (toolSteps.length > 0 || syncConfirmation) && (
                            <div className="mb-2 flex flex-col gap-2 pl-11">
                              <ChatToolSteps steps={toolSteps} />
                              {syncConfirmation && (
                                <SyncDocumentsCard
                                  workspaceName={syncConfirmation.workspaceName}
                                  documentCount={syncConfirmation.documentCount}
                                  syncing={syncConfirmation.syncing}
                                  onConfirm={() => {
                                    const pending = pendingSyncConfirmation.current;
                                    if (pending?.token === syncConfirmation.token) {
                                      pending.settle(true);
                                    }
                                  }}
                                  onCancel={() => {
                                    const pending = pendingSyncConfirmation.current;
                                    if (pending?.token === syncConfirmation.token) {
                                      pending.settle(false);
                                    }
                                  }}
                                />
                              )}
                            </div>
                          )}
                          <MessageBubble
                            message={message}
                            highlightRevision={
                              editingTurn &&
                              (message.id === editingTurn.questionId ||
                                message.id === editingTurn.answerId ||
                                message.id === "live")
                                ? 0
                                : highlightedAnswer?.ids.includes(message.id)
                                  ? highlightedAnswer.revision
                                  : undefined
                            }
                            onEdit={streaming ? undefined : (content) => send(content, message.id)}
                            onPreviewCitations={openCitationPanel}
                            onExportAnswer={
                              isDesktop && !streaming
                                ? (messageId) =>
                                    showExportDialog({
                                      conversationId: activeConversationId,
                                      answerId: messageId,
                                    })
                                : undefined
                            }
                          />
                        </MessageScroller.Item>
                      );
                    })}
                </MessageScroller.Content>
              </MessageScroller.Viewport>
              {isHistoryLoading && !hasVisibleMessages && !streaming && (
                <div
                  className="pointer-events-none absolute inset-0 flex flex-col overflow-hidden px-4 py-8 sm:px-10"
                  role="status"
                  aria-label={t("加载对话中")}
                >
                  <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">
                    <ChatHistorySkeleton />
                  </div>
                </div>
              )}
              <MessageScroller.Button className="absolute bottom-4 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-background px-3 py-1.5 text-xs font-medium shadow-sm inert:hidden">
                <ArrowDown className="size-3" />
                {t("回到最新消息")}
              </MessageScroller.Button>
            </MessageScroller.Root>

            <div className="shrink-0 px-4 pb-5 pt-3 sm:px-10 sm:pb-6">
              <div className="mx-auto w-full max-w-3xl">
                <form
                  ref={formRef}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void send();
                  }}
                >
                  {canUpload && (
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={ACCEPT_STRING}
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void upload(file);
                        event.target.value = "";
                      }}
                    />
                  )}
                  <InputGroup className="chat-composer h-36 gap-2 rounded-3xl border-0 p-4">
                    <InputGroupTextarea
                      ref={inputRef}
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          formRef.current?.requestSubmit();
                        }
                      }}
                      placeholder={t("输入问题…")}
                      aria-label={t("输入问题")}
                      className="chat-composer-input min-h-0 p-0"
                    />
                    <InputGroupAddon align="block-end" className="gap-3 p-0">
                      {canUpload && (
                        <TooltipHint content={t("上传知识库")}>
                          <span
                            className="inline-flex shrink-0"
                            tabIndex={uploadTasks.length > 0 ? 0 : undefined}
                          >
                            <InputGroupButton
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="chat-composer-upload size-10 shrink-0 rounded-full"
                              onClick={() => fileInputRef.current?.click()}
                              disabled={uploadTasks.length > 0}
                              aria-label={t("上传知识库文档")}
                            >
                              <Plus data-icon="inline-start" />
                            </InputGroupButton>
                          </span>
                        </TooltipHint>
                      )}
                      {isDesktop && hasVisibleMessages && (
                        <TooltipHint content={t("存入工作空间")}>
                          <InputGroupButton
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="size-10 shrink-0 rounded-full"
                            onClick={() =>
                              showExportDialog({ conversationId: activeConversationId })
                            }
                            disabled={streaming}
                            aria-label={t("存入工作空间")}
                          >
                            <Save data-icon="inline-start" />
                          </InputGroupButton>
                        </TooltipHint>
                      )}
                      <div className="ml-auto min-w-0">
                        <KnowledgeBaseSelector
                          documents={knowledgeBaseDocuments}
                          selectedIds={selectedKnowledgeBaseIds}
                          onSelectedIdsChange={setSelectedKnowledgeBaseIds}
                          disabled={streaming}
                        />
                      </div>
                      <div className="min-w-0">
                        <ModelSelector
                          models={availableModels}
                          value={activeModel}
                          onValueChange={setSelectedModel}
                          disabled={streaming}
                        />
                      </div>
                      {speech.supported && (
                        <TooltipHint
                          content={
                            speech.status === "recording"
                              ? t("停止语音输入")
                              : speech.status === "correcting"
                                ? t("正在纠错…")
                                : t("语音输入")
                          }
                        >
                          <span
                            className="inline-flex shrink-0"
                            tabIndex={streaming || speech.status === "correcting" ? 0 : undefined}
                          >
                            <InputGroupButton
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className={cn(
                                "chat-composer-mic size-10 shrink-0 rounded-full",
                                speech.status === "recording" &&
                                  "bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive",
                              )}
                              onClick={() => {
                                if (speech.status === "idle") {
                                  voiceBaseInputRef.current = input;
                                  liveVoiceRef.current = "";
                                }
                                speech.toggle();
                              }}
                              disabled={streaming || speech.status === "correcting"}
                              aria-label={
                                speech.status === "recording"
                                  ? t("停止语音输入")
                                  : speech.status === "correcting"
                                    ? t("正在纠错…")
                                    : t("语音输入")
                              }
                              aria-pressed={speech.status === "recording"}
                            >
                              {speech.status === "correcting" ? (
                                <Loader2 data-icon="inline-start" className="animate-spin" />
                              ) : (
                                <Mic
                                  data-icon="inline-start"
                                  className={cn(speech.status === "recording" && "animate-pulse")}
                                />
                              )}
                            </InputGroupButton>
                          </span>
                        </TooltipHint>
                      )}
                      <TooltipHint
                        content={
                          streaming
                            ? t("停止生成")
                            : !input.trim()
                              ? t("请输入文本")
                              : t("发送消息 · Enter 发送，Shift+Enter 换行")
                        }
                      >
                        <span
                          className="inline-flex shrink-0"
                          tabIndex={streaming || !input.trim() ? 0 : undefined}
                        >
                          <InputGroupButton
                            type={streaming ? "button" : "submit"}
                            onClick={streaming ? () => abortRequest.current?.abort() : undefined}
                            variant="default"
                            disabled={!streaming && !input.trim()}
                            size="icon-sm"
                            data-generating={streaming ? "true" : undefined}
                            className="chat-composer-send size-10 shrink-0 rounded-full shadow-none"
                            aria-label={streaming ? t("停止生成") : t("发送消息")}
                            aria-keyshortcuts="Enter"
                          >
                            {streaming ? (
                              <Square data-icon="inline-start" className="fill-current" />
                            ) : (
                              <ArrowUp data-icon="inline-start" />
                            )}
                          </InputGroupButton>
                        </span>
                      </TooltipHint>
                    </InputGroupAddon>
                  </InputGroup>
                </form>
                {(uploadTasks[0] || uploadError) && (
                  <p
                    className={
                      uploadError
                        ? "px-2 pt-1 text-xs text-destructive"
                        : "px-2 pt-1 text-xs text-muted-foreground"
                    }
                  >
                    {uploadError || t("正在上传知识库文档：{p0}", { p0: uploadTasks[0].name })}
                  </p>
                )}
              </div>
            </div>
          </MessageScroller.Provider>
        </div>

        {activeCitations && (
          <>
            <PanelResizeHandle onResize={handlePanelResize} onResizeEnd={handlePanelResizeEnd} />
            <CitationPanel
              key={activeCitations.revision}
              citations={activeCitations.citations}
              initialDocumentId={activeCitations.documentId}
              width={panelWidth}
              onClose={() => setActiveCitations(null)}
            />
          </>
        )}

        <ExportChatDialog
          key={exportDialog.token}
          open={exportDialog.open}
          onOpenChange={(open) =>
            setExportDialog((current) =>
              current.token === exportDialog.token ? { ...current, open } : current,
            )
          }
          conversationId={exportDialog.conversationId}
          initialAnswerId={exportDialog.answerId}
          initialScope={exportDialog.initialScope}
          initialFormat={exportDialog.format}
          initialTitle={exportDialog.title}
          draft={exportDialog.draft}
          onSaved={
            exportDialog.toolCallId
              ? (saved) => completeExportTool(exportDialog.token, saved)
              : undefined
          }
          onCancel={
            exportDialog.toolCallId ? () => cancelExportTool(exportDialog.token) : undefined
          }
        />
        <SendSummaryEmailDialog
          open={sendEmailDialog !== null}
          onOpenChange={(open) => {
            if (!open) {
              const pending = pendingSendEmail.current;
              if (pending) pending.settle(null);
              else setSendEmailDialog(null);
            }
          }}
          toName={sendEmailDialog?.draft.toName}
          toEmail={sendEmailDialog?.draft.toEmail}
          subject={sendEmailDialog?.draft.subject ?? ""}
          content={sendEmailDialog?.draft.content ?? ""}
          sending={sendEmailDialog?.sending ?? false}
          onSend={(values) => {
            const pending = pendingSendEmail.current;
            if (pending && sendEmailDialog) pending.settle(values);
          }}
        />
        <SystemDictationDialog
          open={dictationGuide !== null}
          onOpenChange={(open) => {
            if (!open) setDictationGuide(null);
          }}
          reason={dictationGuide ?? "service"}
        />
      </div>
    </div>
  );
}
function MobileNewConversationButton() {
  const { t } = useI18n();
  const router = useRouter();
  const { isMobile, mobileOpen } = useSidebar();
  const { setActiveConversation, streaming } = useChatStore();
  if (!isMobile || mobileOpen) return null;
  return (
    <TooltipHint content={t("新建对话")} side="bottom">
      <button
        type="button"
        className="fixed right-3 top-3 z-30 flex size-10 items-center justify-center rounded-xl bg-card text-foreground shadow-md transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
        disabled={streaming}
        onClick={() => {
          setActiveConversation(null);
          router.push("/chat");
          window.dispatchEvent(new Event("kqa:new-conversation"));
        }}
        aria-label={t("新建对话")}
      >
        <Plus className="size-5" />
      </button>
    </TooltipHint>
  );
}
function createPendingMessageId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  // 仅用于浏览器内的乐观消息占位；服务端消息仍使用数据库生成的 UUID。
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
function MessageBubble({
  message,
  onPreviewCitations,
  onEdit,
  onExportAnswer,
  highlightRevision,
}: {
  message: Message;
  highlightRevision?: number;
  onEdit?: (content: string) => Promise<void>;
  onPreviewCitations: (citations: CitationChunk[], documentId: string) => void;
  onExportAnswer?: (messageId: string) => void;
}) {
  const { t } = useI18n();
  const isUser = message.role === "user";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);
  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(message.content);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = message.content;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    }
    setCopied(true);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className={`group/message flex gap-3.5 ${isUser ? "flex-row-reverse" : ""}`}>
      <div
        className={`flex size-8 shrink-0 items-center justify-center rounded-full ${
          isUser ? "bg-primary text-primary-foreground shadow-sm" : "bg-card text-primary shadow-sm"
        }`}
      >
        {isUser ? <UserIcon className="size-4" /> : <Bot className="size-4" />}
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-col",
          editing ? "w-full max-w-xl" : "max-w-[85%] sm:max-w-[80%]",
          isUser ? "items-end" : "items-start",
        )}
      >
        <div
          className={cn(
            "min-w-0 max-w-full scroll-my-8 rounded-2xl text-sm leading-6 shadow-sm transition-shadow duration-500 motion-reduce:transition-none",
            highlightRevision !== undefined && "ring-2 ring-primary/60 shadow-lg shadow-primary/10",
            editing
              ? "w-full border border-border bg-card p-4 text-foreground"
              : isUser
                ? "rounded-tr-md bg-primary px-4 py-3 text-primary-foreground"
                : "rounded-tl-md bg-card px-4 py-3 text-foreground",
          )}
        >
          {editing ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <Pencil className="size-3.5" aria-hidden="true" />
                {t("编辑问题")}
              </div>
              <Textarea
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === "Escape") setEditing(false);
                }}
                aria-label={t("编辑问题")}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                maxLength={20000}
                rows={3}
                className="min-h-28 resize-y"
              />
              <div className="flex flex-col gap-3 border-t border-border pt-3">
                <p className="text-xs leading-5 text-muted-foreground">
                  {t("保存后将替换原问题并重新生成回答。")}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                    {t("取消")}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!draft.trim() || !onEdit || draft.trim() === message.content.trim()}
                    onClick={() => {
                      setEditing(false);
                      void onEdit?.(draft.trim());
                    }}
                  >
                    <Check data-icon="inline-start" />
                    {t("保存并重新生成")}
                  </Button>
                </div>
              </div>
            </div>
          ) : isUser ? (
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          ) : message.content ? (
            <MessageMarkdown content={message.content} />
          ) : (
            <ThinkingIndicator />
          )}
          {message.citations && message.citations.length > 0 && (
            <CitationPreview citations={message.citations} onSelect={onPreviewCitations} />
          )}
        </div>
        {message.id !== "live" && !editing && (
          <div className="mt-1 flex items-center gap-1.5 opacity-100 transition-opacity duration-200 md:opacity-0 md:group-hover/message:opacity-100 md:group-focus-within/message:opacity-100">
            {message.createdAt && (
              <span className="tabular-nums text-xs text-muted-foreground">
                {formatMessageTime(message.createdAt)}
              </span>
            )}
            <TooltipHint content={copied ? t("已复制") : t("复制消息")}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 rounded-lg text-muted-foreground/60 hover:text-muted-foreground"
                onClick={() => void copyMessage()}
                aria-label={copied ? t("消息已复制") : t("复制消息")}
              >
                {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
              </Button>
            </TooltipHint>
            {!isUser && onExportAnswer && (
              <TooltipHint content={t("存入工作空间")}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 rounded-lg text-muted-foreground/60 hover:text-muted-foreground"
                  onClick={() => onExportAnswer(message.id)}
                  aria-label={t("存入工作空间")}
                >
                  <Save data-icon="inline-start" />
                </Button>
              </TooltipHint>
            )}
            {isUser && onEdit && (
              <TooltipHint content={t("编辑问题")}>
                <Button
                  type="button"
                  className="size-7 rounded-lg text-muted-foreground/60 hover:text-muted-foreground"
                  variant="ghost"
                  size="icon"
                  aria-label={t("编辑问题")}
                  onClick={() => {
                    setDraft(message.content);
                    setEditing(true);
                  }}
                >
                  <Pencil />
                </Button>
              </TooltipHint>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
function ThinkingIndicator() {
  const { t } = useI18n();
  return (
    <div className={styles.orbit} role="status" aria-label={t("正在思考")}>
      <span />
      <span />
      <span />
    </div>
  );
}

/** 消息气泡里的引用来源列表：点击后在右侧预览面板打开对应文档。 */
function CitationPreview({
  citations,
  onSelect,
}: {
  citations: CitationChunk[];
  onSelect: (citations: CitationChunk[], documentId: string) => void;
}) {
  const { t } = useI18n();
  // 引用按钮按文档去重；完整 citations 交给预览面板，面板内可切换文档
  const documentButtons = useMemo(() => {
    const seen = new Map<string, string>();
    for (const citation of citations) {
      if (!seen.has(citation.documentId)) seen.set(citation.documentId, citation.filename);
    }
    return [...seen.entries()].map(([documentId, filename]) => ({ documentId, filename }));
  }, [citations]);
  return (
    <div className="mt-2 flex flex-col items-start gap-1 pt-2 text-xs opacity-80">
      <p className="font-medium">{t("引用来源：")}</p>
      {documentButtons.map(({ documentId, filename }) => (
        <button
          key={documentId}
          type="button"
          className="group/citation inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-primary/10 hover:text-primary focus-visible:bg-primary/10 focus-visible:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => onSelect(citations, documentId)}
          title={t("预览引用文档")}
        >
          <FileText className="size-3 shrink-0" />
          <span className="truncate">{filename}</span>
          <ArrowUpRight
            aria-hidden="true"
            className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/citation:opacity-100 group-focus-visible/citation:opacity-100 [@media(hover:none)]:opacity-100"
          />
        </button>
      ))}
    </div>
  );
}
/**
 * 聊天区与文档预览面板之间的拖拽手柄。
 * hover 显示拖拽光标与细线高亮；拖拽期间通过 html[data-panel-resizing]
 * 让侧栏右缘联动高亮、全局切换 col-resize 光标并禁止文本选中（见 globals.css）。
 */
function PanelResizeHandle({
  onResize,
  onResizeEnd,
}: {
  onResize: (clientX: number) => void;
  onResizeEnd: () => void;
}) {
  const { t } = useI18n();
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    document.documentElement.setAttribute("data-panel-resizing", "true");
    return () => document.documentElement.removeAttribute("data-panel-resizing");
  }, [dragging]);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("调整文档预览宽度")}
      className={cn(
        "group/handle relative hidden w-2 shrink-0 cursor-col-resize touch-none transition-colors md:block",
        "hover:bg-primary/10",
        dragging && "bg-primary/20",
      )}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (dragging) onResize(event.clientX);
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        setDragging(false);
        onResizeEnd();
      }}
      onPointerCancel={() => setDragging(false)}
    >
      <div
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover/handle:bg-primary/50",
          dragging && "bg-primary/60",
        )}
      />
    </div>
  );
}
function ChatHistorySkeleton() {
  const { t } = useI18n();
  const rows = ["user-one", "assistant-one", "user-two", "assistant-two", "user-three"] as const;
  return (
    <div className="flex flex-col gap-7" aria-label={t("正在加载消息")} role="status">
      {rows.map((row, index) => {
        const isUser = index % 2 === 0;
        return (
          <div key={row} className={`flex gap-3.5 ${isUser ? "flex-row-reverse" : ""}`}>
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div
              className={`flex flex-col gap-2 rounded-2xl p-4 ${isUser ? "w-2/5 rounded-tr-md" : "w-3/5 rounded-tl-md bg-card"}`}
            >
              <Skeleton className="h-4 w-full" />
              {!isUser && <Skeleton className="h-4 w-3/5" />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Explicit sends must re-enable scrolling even after the user browsed older messages. */
function ScrollToSentMessage({
  messageId,
  align = "start",
  revision,
}: {
  revision?: number;
  messageId?: string;
  align?: "start" | "nearest";
}) {
  const { scrollToMessage } = useMessageScroller();
  const lastTarget = useRef<{ messageId: string; align: string } | null>(null);
  useEffect(() => {
    if (!messageId) return;
    if (
      revision === undefined &&
      lastTarget.current?.messageId === messageId &&
      lastTarget.current.align === align
    )
      return;
    lastTarget.current = { messageId, align };
    const frame = window.requestAnimationFrame(() => {
      scrollToMessage(messageId, {
        align,
        scrollMargin: 24,
        behavior: "instant",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [messageId, align, revision, scrollToMessage]);
  return null;
}
