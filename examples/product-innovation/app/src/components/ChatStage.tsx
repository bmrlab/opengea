import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  findStructuredReviewForMessage,
  findStructuredReviewForToolStep,
  formatStructuredSummaryPill,
  groupTraceAnnotations,
  type AnnotationTargetRef,
  type StructuredAnnotationDraft,
  type StructuredAnnotationRecord,
} from "../../../lib/structured-annotation.ts";
import type { ParsedTrace } from "../../../lib/trace-parser.ts";
import type {
  ConfiguredAgentResolution,
  GeaAgentItem,
  GeaAnnotationItem,
  GeaTraceListItem,
} from "../api.ts";
import { MarkdownContent } from "../markdown.tsx";
import {
  formatDuration,
  formatNumber,
  formatPercent,
  type UiMessage,
  type UiToolCall,
} from "../types.ts";
import { StructuredAnnotationPopover } from "./StructuredAnnotationPopover.tsx";

const QUICK_PROMPTS = [
  {
    label: "主角 Case · 无糖气泡茶（5.0–6.5 元）",
    prompt:
      "帮我为 25–35 岁一线城市职场人群设计一款便利店 5.0–6.5 元价格带的无糖气泡茶新品，要求 0 糖 0 卡、不含人工甜味剂、突出真茶原萃和绵密微气，并严格符合中国普通食品合规红线，给出新品立项结论与 GTM 方案。",
  },
  {
    label: "副 Case · 低糖电解质水（4.5–5.5 元）",
    prompt:
      "帮我规划一款面向 18–28 岁通勤与轻运动人群的便利店低糖电解质水新品，定价控制在 4.5–5.5 元，主打清爽不齁甜的日常补水体验，严格遵守中国普通食品合规红线，给出立项建议与 60 天试点方案。",
  },
  {
    label: "职场轻负担 · 办公高蛋白脆片",
    prompt:
      "帮我们规划一款面向 25–35 岁一线城市白领下午茶工位场景的高蛋白轻负担零食，单袋零售价不超过 12 元、不油手低异味，主打便利店与电商渠道，严格符合普通食品合规红线。",
  },
];

const STEP_LABELS: Record<string, { step: string; title: string }> = {
  webSearch: { step: "Search", title: "桌面研究 · Web Search" },
  web_search: { step: "Search", title: "桌面研究 · Web Search" },
  web_fetch: { step: "Fetch", title: "网页正文读取" },
  loadSkill: { step: "Skill", title: "内部规范手册" },
  bash: { step: "Python", title: "沙箱计算 · Bash / Python" },
  readFile: { step: "File", title: "读取工作区文档" },
  listDirectory: { step: "Dir", title: "浏览工作区目录" },
  readToolOutput: { step: "Read", title: "读取工具输出" },
};

export interface HydratedToolStep extends UiToolCall {
  spanId?: string;
  durationMs?: number;
}

function tryFormatJsonText(raw: string | unknown): string {
  if (typeof raw !== "string") {
    try {
      return JSON.stringify(raw, null, 2);
    } catch {
      return String(raw);
    }
  }
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return raw;
    }
  }
  return raw;
}

export function hydrateToolStepsWithTrace(
  liveTools: UiToolCall[],
  parsedTrace?: ParsedTrace | null,
): HydratedToolStep[] {
  const toolSpans = (parsedTrace?.spans ?? []).filter(
    (s) => s.category === "tool" && s.tool,
  );
  const usedSpanIds = new Set<string>();

  const hydrated: HydratedToolStep[] = liveTools.map((tool) => {
    let matched = toolSpans.find(
      (s) =>
        !usedSpanIds.has(s.spanId) &&
        s.tool?.toolCallId &&
        s.tool.toolCallId === tool.toolCallId,
    );
    if (!matched) {
      matched = toolSpans.find(
        (s) =>
          !usedSpanIds.has(s.spanId) &&
          s.tool?.toolName.toLowerCase() === tool.toolName.toLowerCase(),
      );
    }
    if (matched) usedSpanIds.add(matched.spanId);

    return {
      ...tool,
      spanId: matched?.spanId,
      durationMs: matched?.durationMs,
      input:
        tool.input !== undefined
          ? tool.input
          : matched?.tool?.argsPreview ?? undefined,
      output:
        tool.output !== undefined
          ? tool.output
          : matched?.tool?.resultPreview ?? undefined,
    };
  });

  // Include any OTLP tool spans not yet in liveTools (e.g., historical reloaded sessions)
  for (const span of toolSpans) {
    if (usedSpanIds.has(span.spanId)) continue;
    hydrated.push({
      toolCallId: span.tool?.toolCallId ?? span.spanId,
      toolName: span.tool?.toolName ?? span.name,
      status: span.statusCode === "error" ? "error" : "done",
      input: span.tool?.argsPreview ?? undefined,
      output: span.tool?.resultPreview ?? undefined,
      spanId: span.spanId,
      durationMs: span.durationMs,
    });
  }

  return hydrated;
}

interface ToolCardProps {
  tool: HydratedToolStep;
  runId?: string;
  isStreaming: boolean;
  stepReview: StructuredAnnotationRecord | null;
  isPopoverOpen: boolean;
  onTogglePopover: () => void;
  onClosePopover: () => void;
  onSaveReview: (draft: StructuredAnnotationDraft) => Promise<void>;
  onDeleteReview: (annotationIds: string[]) => Promise<void>;
  onLocateSpan: (runId: string, spanId?: string) => void;
}

function ToolCard({
  tool,
  runId,
  isStreaming,
  stepReview,
  isPopoverOpen,
  onTogglePopover,
  onClosePopover,
  onSaveReview,
  onDeleteReview,
  onLocateSpan,
}: ToolCardProps) {
  const [open, setOpen] = useState(false);

  const meta = STEP_LABELS[tool.toolName];
  const hasPayload =
    tool.input !== undefined ||
    tool.output !== undefined ||
    Boolean(tool.inputText) ||
    Boolean(tool.errorText);
  const summaryPill = stepReview ? formatStructuredSummaryPill(stepReview) : null;
  const canAnnotate = Boolean(runId && !isStreaming);

  return (
    <div
      className={`tool-card tool-card-${tool.status} ${
        isPopoverOpen ? "has-open-popover" : ""
      }`}
    >
      <div className="tool-card-header-wrap">
        <button
          type="button"
          className="tool-card-header"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <span className={`tool-dot tool-dot-${tool.status}`} />
          <span className="tool-name">
            {meta ? (
              <>
                <span className="tool-step-tag">{meta.step}</span> {meta.title}
                <code className="tool-fn-code">{tool.toolName}</code>
              </>
            ) : (
              <code className="tool-fn-code">{tool.toolName}</code>
            )}
          </span>
          {tool.durationMs !== undefined && (
            <span className="tool-dur-badge">
              {tool.durationMs === 0 && tool.toolName === "loadSkill"
                ? "内置手册"
                : formatDuration(tool.durationMs)}
            </span>
          )}
          <span className="tool-status-label">
            {tool.status === "running"
              ? "Running..."
              : tool.status === "error"
                ? "Error"
                : "Done"}
          </span>
          <span className="tool-chevron">{open ? "▾" : "▸"}</span>
        </button>

        {canAnnotate && (
          <div className="tool-header-ann-slot">
            {summaryPill && (
              <button
                type="button"
                className={`ann-summary-pill tone-${summaryPill.tone}`}
                onClick={onTogglePopover}
                title={stepReview?.note || summaryPill.text}
              >
                <span className="ann-summary-dot" />
                <span>{summaryPill.text}</span>
              </button>
            )}
            <button
              type="button"
              className={`hover-annotate-btn ${isPopoverOpen ? "is-active" : ""}`}
              onClick={onTogglePopover}
              aria-label={`标注工具调用 ${tool.toolName}`}
              aria-expanded={isPopoverOpen}
            >
              标注
            </button>
          </div>
        )}
      </div>

      {open && (
        <div className="tool-card-body">
          {(tool.input !== undefined || tool.inputText) && (
            <div className="tool-section">
              <div className="tool-section-label">Input</div>
              <pre className="tool-json">
                {tool.input !== undefined
                  ? tryFormatJsonText(tool.input)
                  : tool.inputText}
              </pre>
            </div>
          )}
          {tool.output !== undefined && (
            <div className="tool-section">
              <div className="tool-section-label">Output</div>
              <pre className="tool-json">{tryFormatJsonText(tool.output)}</pre>
            </div>
          )}
          {tool.errorText && (
            <div className="tool-section tool-error-box">{tool.errorText}</div>
          )}
          {!hasPayload && (
            <p className="muted-text">No serialized tool payload captured for this step.</p>
          )}

          {runId && (
            <div className="tool-action-bar">
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => onLocateSpan(runId, tool.spanId)}
              >
                在 Trace 中定位
              </button>
              {tool.spanId && (
                <code className="tool-span-chip">span {tool.spanId.slice(0, 8)}</code>
              )}
            </div>
          )}
        </div>
      )}

      {isPopoverOpen && runId && (
        <div className="tool-popover-host">
          <StructuredAnnotationPopover
            target={{
              kind: "tool",
              toolName: tool.toolName,
              spanId: tool.spanId ?? null,
            }}
            existing={stepReview}
            onSave={onSaveReview}
            onDelete={onDeleteReview}
            onClose={onClosePopover}
          />
        </div>
      )}
    </div>
  );
}

interface ChatStageProps {
  messages: UiMessage[];
  selectedAgent: GeaAgentItem | null;
  activeVersionLabel?: string;
  agentConfigIssue: ConfiguredAgentResolution | null;
  activeSessionTitle: string | null;
  prefillPrompt?: { id: number; text: string } | null;
  isStreaming: boolean;
  isLoadingSession: boolean;
  activeRunId: string | null;
  selectedTraceRunId: string | null;
  tracesByRunId: Record<string, GeaTraceListItem>;
  parsedTracesByTraceId: Record<string, ParsedTrace>;
  annotationsByTraceId: Record<string, GeaAnnotationItem[]>;
  errorBanner: string | null;
  onDismissError: () => void;
  onRetryAgentResolution: () => Promise<void>;
  onSendMessage: (text: string) => Promise<void>;
  onStopStream: () => Promise<void>;
  onInspectRun: (runId: string, spanId?: string) => void;
  onSaveStructuredAnnotation: (
    runId: string,
    target: AnnotationTargetRef,
    draft: StructuredAnnotationDraft,
  ) => Promise<void>;
  onDeleteAnnotations: (runId: string, annotationIds: string[]) => Promise<void>;
}

export function ChatStage({
  messages,
  selectedAgent,
  activeVersionLabel,
  agentConfigIssue,
  activeSessionTitle,
  prefillPrompt,
  isStreaming,
  isLoadingSession,
  activeRunId,
  selectedTraceRunId,
  tracesByRunId,
  parsedTracesByTraceId,
  annotationsByTraceId,
  errorBanner,
  onDismissError,
  onRetryAgentResolution,
  onSendMessage,
  onStopStream,
  onInspectRun,
  onSaveStructuredAnnotation,
  onDeleteAnnotations,
}: ChatStageProps) {
  const [draft, setDraft] = useState("");
  const [openPopoverKey, setOpenPopoverKey] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, isStreaming]);

  useEffect(() => {
    if (prefillPrompt?.text) {
      setDraft(prefillPrompt.text);
      textareaRef.current?.focus();
    }
  }, [prefillPrompt?.id, prefillPrompt?.text]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    setDraft("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    await onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleInputResize = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setDraft(e.target.value);
    e.target.style.height = "auto";
    e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
  };

  const handleQuickPrompt = (prompt: string) => {
    setDraft(prompt);
    textareaRef.current?.focus();
  };

  const togglePopoverKey = (key: string) => {
    setOpenPopoverKey((prev) => (prev === key ? null : key));
  };

  const agentMissingBanner = useMemo(() => {
    if (!agentConfigIssue || agentConfigIssue.found) return null;
    const avail = agentConfigIssue.availableAgents ?? [];
    return (
      <div className="agent-config-banner" role="alert">
        <div className="agent-config-banner-top">
          <strong>未找到配置的 Agent（拒绝自动回退到其他机器人）</strong>
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() => void onRetryAgentResolution()}
          >
            重新检测
          </button>
        </div>
        <p className="agent-config-msg">
          {agentConfigIssue.error?.message ??
            "Configured ProductInnovation agent was not found on the bound API endpoint."}
        </p>
        <div className="agent-config-grid">
          <span>
            Bound Endpoint: <code>{agentConfigIssue.endpoint ?? "—"}</code>
          </span>
          <span>
            Environment: <code>{agentConfigIssue.environment ?? "—"}</code>
          </span>
          <span>
            Expected Slug:{" "}
            <code>
              {agentConfigIssue.expectedSlug ??
                agentConfigIssue.expectedId ??
                "product-innovation"}
            </code>
          </span>
          <span>
            Available Agents:{" "}
            <code>
              {avail.length > 0
                ? avail.map((a) => (a.slug ? `${a.name} (${a.slug})` : a.name)).join(", ")
                : "(none)"}
            </code>
          </span>
        </div>
        <div className="agent-config-fix">
          <span>
            本地调试：运行 <code>pnpm dev:all</code>（或先 <code>pnpm dev</code> 再{" "}
            <code>pnpm app:dev:local</code>，并在 <code>.env</code> 中设置{" "}
            <code>GEA_AGENTS_API_URL=http://127.0.0.1:8788</code>）。
          </span>
          <span>
            云端 Preview：运行{" "}
            <code>gea worker deploy --workspace &lt;ws&gt; --project &lt;slug&gt; .</code> 并在{" "}
            <code>.env</code> 设置 <code>GEA_AGENT_ENVIRONMENT=preview</code>。
          </span>
        </div>
      </div>
    );
  }, [agentConfigIssue, onRetryAgentResolution]);

  return (
    <main className="chat-stage">
      {agentMissingBanner}

      {errorBanner && (
        <div className="error-banner" role="alert">
          <span>{errorBanner}</span>
          <button type="button" className="btn-icon" onClick={onDismissError}>
            ×
          </button>
        </div>
      )}

      <div className="chat-scroll">
        {isLoadingSession ? (
          <div className="chat-empty">
            <div className="spinner" />
            <p className="muted-text">Loading conversation history from GEA...</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-welcome">
            <div className="welcome-eyebrow">
              {selectedAgent
                ? `${selectedAgent.name ?? selectedAgent.title ?? selectedAgent.slug ?? "ProductInnovation"}${activeVersionLabel ? ` · ${activeVersionLabel}` : ""} · Live Open API V1`
                : "Product Innovation Agent · Live Open API V1"}
            </div>
            <h1 className="welcome-title">
              {activeSessionTitle || "从一条新品 Brief 开始五步研发"}
            </h1>
            <p className="welcome-subtitle">
              实时流式运行 ProductInnovation Agent，展开每一步工具调用、查看 Token 与 Prompt Cache
              命中率、Context Compaction；悬停在任意回复或工具步骤上即可一键结构化标注。
            </p>

            <div className="prompt-chips">
              {QUICK_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="prompt-chip"
                  onClick={() => handleQuickPrompt(item.prompt)}
                  disabled={isStreaming || !selectedAgent}
                >
                  <span className="prompt-chip-title">{item.label}</span>
                  <span className="prompt-chip-preview">{item.prompt}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="message-list">
            {messages.map((msg) => {
              if (msg.role === "user") {
                return (
                  <div key={msg.id} className="msg-row msg-row-user">
                    <div className="msg-bubble-user">{msg.text}</div>
                  </div>
                );
              }

              const usage = msg.liveUsage;
              const inTok = usage?.totalUsage?.inputTokens ?? null;
              const outTok = usage?.totalUsage?.outputTokens ?? null;
              const cacheRead = usage?.promptCache.hasCacheMetrics
                ? usage.promptCache.cacheReadTokens
                : null;
              const hitRate = usage?.promptCache.hasCacheMetrics
                ? usage.promptCache.cacheHitRate
                : null;
              const hasCompaction =
                msg.compactions.length > 0 ||
                (usage?.compactionEvents?.length ?? 0) > 0;
              const isCompacting =
                msg.streaming &&
                msg.compactions.length > 0 &&
                msg.compactions[msg.compactions.length - 1]?.status === "started";
              const isSelectedRun = Boolean(msg.runId && msg.runId === selectedTraceRunId);
              const linkedTrace = msg.runId ? tracesByRunId[msg.runId] : undefined;
              const parsedTrace = linkedTrace
                ? parsedTracesByTraceId[linkedTrace.traceId]
                : undefined;
              const traceAnnotations = linkedTrace
                ? (annotationsByTraceId[linkedTrace.traceId] ?? [])
                : [];
              const spanNameById: Record<string, string> = {};
              for (const span of parsedTrace?.spans ?? []) {
                spanNameById[span.spanId] = span.tool?.toolName ?? span.name;
              }
              const { structured } = groupTraceAnnotations(traceAnnotations, spanNameById);
              const messageReview = findStructuredReviewForMessage(structured);
              const messageSummaryPill = messageReview
                ? formatStructuredSummaryPill(messageReview)
                : null;
              const hydratedSteps = hydrateToolStepsWithTrace(msg.tools, parsedTrace);
              const msgPopoverKey = msg.runId ? `msg:${msg.runId}` : null;
              const isMsgPopoverOpen = Boolean(
                msgPopoverKey && openPopoverKey === msgPopoverKey,
              );

              return (
                <article
                  key={msg.id}
                  className={`msg-row msg-row-assistant ${
                    isMsgPopoverOpen ? "has-open-popover" : ""
                  }`}
                >
                  <div className="assistant-avatar" aria-hidden="true">
                    PI
                  </div>
                  <div className="assistant-body">
                    {msg.reasoning && (
                      <details className="reasoning-block">
                        <summary>Reasoning</summary>
                        <pre className="reasoning-text">{msg.reasoning}</pre>
                      </details>
                    )}

                    {msg.compactions.length > 0 && (
                      <div className="live-compaction-bar">
                        <span
                          className={`compaction-pill ${
                            isCompacting ? "compaction-pill-active" : ""
                          }`}
                        >
                          <span className="compaction-dot" />
                          {isCompacting
                            ? "Context Compaction in progress..."
                            : `Context Compacted (${
                                msg.compactions.filter((c) => c.status === "completed")
                                  .length || 1
                              }x)`}
                        </span>
                      </div>
                    )}

                    {hydratedSteps.length > 0 && (
                      <div className="tool-stack" aria-label="Execution steps">
                        {hydratedSteps.map((tool) => {
                          const stepKey = msg.runId
                            ? `tool:${msg.runId}:${tool.spanId ?? tool.toolCallId}`
                            : "";
                          const stepReview = findStructuredReviewForToolStep(
                            structured,
                            tool.toolName,
                            tool.spanId,
                          );
                          return (
                            <ToolCard
                              key={`${tool.toolCallId}-${tool.spanId ?? ""}`}
                              tool={tool}
                              runId={msg.runId}
                              isStreaming={Boolean(msg.streaming)}
                              stepReview={stepReview}
                              isPopoverOpen={Boolean(stepKey && openPopoverKey === stepKey)}
                              onTogglePopover={() => stepKey && togglePopoverKey(stepKey)}
                              onClosePopover={() => setOpenPopoverKey(null)}
                              onSaveReview={async (reviewDraft) => {
                                if (!msg.runId) return;
                                await onSaveStructuredAnnotation(
                                  msg.runId,
                                  {
                                    kind: "tool",
                                    toolName: tool.toolName,
                                    spanId: tool.spanId ?? null,
                                  },
                                  reviewDraft,
                                );
                              }}
                              onDeleteReview={async (ids) => {
                                if (!msg.runId) return;
                                await onDeleteAnnotations(msg.runId, ids);
                              }}
                              onLocateSpan={(rid, sid) => onInspectRun(rid, sid)}
                            />
                          );
                        })}
                      </div>
                    )}

                    <div className="assistant-text">
                      {msg.text ? (
                        <MarkdownContent content={msg.text} />
                      ) : msg.streaming ? (
                        <span className="streaming-placeholder">
                          Thinking and orchestrating steps...
                        </span>
                      ) : null}
                      {msg.streaming && <span className="stream-cursor" />}
                    </div>

                    {msg.error && (
                      <div className="msg-error-inline">{msg.error}</div>
                    )}

                    {msg.runId && !msg.streaming && (
                      <div className="msg-footer-row">
                        <div className="msg-ann-slot">
                          {messageSummaryPill && (
                            <button
                              type="button"
                              className={`ann-summary-pill tone-${messageSummaryPill.tone}`}
                              onClick={() => msgPopoverKey && togglePopoverKey(msgPopoverKey)}
                              title={messageReview?.note || messageSummaryPill.text}
                            >
                              <span className="ann-summary-dot" />
                              <span>{messageSummaryPill.text}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className={`hover-annotate-btn ${
                              isMsgPopoverOpen ? "is-active" : ""
                            }`}
                            onClick={() => msgPopoverKey && togglePopoverKey(msgPopoverKey)}
                            aria-label="标注整轮回复"
                            aria-expanded={isMsgPopoverOpen}
                          >
                            标注
                          </button>
                        </div>

                        <div className="telemetry-strip">
                          {(inTok !== null || outTok !== null) && (
                            <span
                              className="tele-pill"
                              title="Real token counters captured from GEA run usage"
                            >
                              {formatNumber(inTok)} in / {formatNumber(outTok)} out
                            </span>
                          )}

                          {cacheRead !== null && (
                            <span
                              className={`tele-pill ${
                                (hitRate ?? 0) > 0 ? "tele-pill-cache" : ""
                              }`}
                              title="Real Prompt Cache metrics captured live from SSE data-run-usage"
                            >
                              Cache {formatNumber(cacheRead)}
                              {hitRate !== null ? ` · ${formatPercent(hitRate)}` : ""}
                            </span>
                          )}

                          {hasCompaction && (
                            <span className="tele-pill tele-pill-compaction">
                              Compaction
                            </span>
                          )}

                          <button
                            type="button"
                            className={`tele-inspect-btn ${isSelectedRun ? "active" : ""}`}
                            onClick={() => onInspectRun(msg.runId!)}
                          >
                            {isSelectedRun ? "Inspecting Trace" : "Trace →"}
                          </button>
                        </div>
                      </div>
                    )}

                    {isMsgPopoverOpen && msg.runId && (
                      <StructuredAnnotationPopover
                        target={{ kind: "message" }}
                        existing={messageReview}
                        onSave={async (reviewDraft) => {
                          await onSaveStructuredAnnotation(
                            msg.runId!,
                            { kind: "message" },
                            reviewDraft,
                          );
                        }}
                        onDelete={async (ids) => {
                          await onDeleteAnnotations(msg.runId!, ids);
                        }}
                        onClose={() => setOpenPopoverKey(null)}
                      />
                    )}
                  </div>
                </article>
              );
            })}
            <div ref={scrollEndRef} />
          </div>
        )}
      </div>

      <div className="composer-wrap">
        <form className="composer-box" onSubmit={handleSubmit}>
          <textarea
            ref={textareaRef}
            className="composer-input"
            rows={1}
            placeholder={
              selectedAgent
                ? `给 ${selectedAgent.name ?? selectedAgent.title ?? "ProductInnovation"} 发送新品 Brief，按 Enter 发送，Shift+Enter 换行...`
                : "未连接到 ProductInnovation Agent — 请根据上方配置提示启动本地 Agent 或部署到云端..."
            }
            value={draft}
            onChange={handleInputResize}
            onKeyDown={handleKeyDown}
            disabled={!selectedAgent || isStreaming}
          />
          <div className="composer-actions">
            <span className="composer-hint">
              {selectedAgent
                ? `${selectedAgent.name ?? selectedAgent.slug ?? selectedAgent.id.slice(0, 8)}`
                : "Agent not bound"}
            </span>
            {isStreaming ? (
              <button
                type="button"
                className="btn-stop"
                onClick={() => void onStopStream()}
                disabled={!activeRunId}
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                className="btn-send"
                disabled={!draft.trim() || !selectedAgent}
              >
                Send
              </button>
            )}
          </div>
        </form>
      </div>
    </main>
  );
}
