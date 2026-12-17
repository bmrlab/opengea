import React, { useEffect, useMemo, useRef, useState } from "react";
import type { PromptVersion } from "../../../instructions.ts";
import type { LiveAddedBenchmarkEntry } from "../../../lib/benchmark-evolution.ts";
import type { RunUsageRecord } from "../../../lib/run-usage.ts";
import {
  buildStructuredAnnotationBodies,
  findStructuredReviewForMessage,
  findStructuredReviewForToolStep,
  formatStructuredSummaryPill,
  groupTraceAnnotations,
  judgmentByLabel,
  type AnnotationTargetRef,
  type StructuredAnnotationDraft,
  type StructuredAnnotationRecord,
} from "../../../lib/structured-annotation.ts";
import {
  DEFAULT_TRACE_RETRY_DELAYS_MS,
  loadTraceWithBoundedRetry,
} from "../../../lib/trace-loader.ts";
import type { ParsedSpan, ParsedTrace } from "../../../lib/trace-parser.ts";
import {
  addTraceToBenchmark,
  buildGeaTraceDeepLink,
  deleteTraceAnnotation,
  getAnnotationContext,
  getBenchmarkEvolution,
  getFullTrace,
  getRun,
  getRunUsage,
  listTraceAnnotations,
  listTracesForRunOnce,
  upsertTraceAnnotation,
  type AuthSessionInfo,
  type GeaAnnotationItem,
  type GeaRunDetail,
} from "../api.ts";
import { MarkdownContent } from "../markdown.tsx";
import {
  formatDuration,
  formatNumber,
  formatPercent,
  type UiToolCall,
} from "../types.ts";
import { StructuredAnnotationPopover } from "./StructuredAnnotationPopover.tsx";

export type TraceInspectorTab = "thread" | "spans" | "annotations";

const BUSINESS_TOOL_NAMES: Record<string, string> = {
  webSearch: "桌面研究 · Web Search",
  web_search: "桌面研究 · Web Search",
  web_fetch: "网页正文读取",
  loadSkill: "内部规范手册",
  bash: "沙箱计算 · Bash / Python",
  readFile: "读取工作区文档",
  listDirectory: "浏览工作区目录",
  readToolOutput: "读取工具输出",
};

function getBusinessStepName(toolName: string): string | null {
  return BUSINESS_TOOL_NAMES[toolName] ?? null;
}

function getSpanDisplayTitle(span: ParsedSpan): { primary: string; secondary: string | null } {
  if (span.category === "tool" && span.tool) {
    const biz = getBusinessStepName(span.tool.toolName);
    if (biz) return { primary: biz, secondary: span.tool.toolName };
    return { primary: span.tool.toolName, secondary: null };
  }
  if (span.category === "compaction") {
    return { primary: "Context Compaction", secondary: span.compaction?.outcome ?? null };
  }
  return { primary: span.name, secondary: null };
}

function formatPrettyContent(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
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

function parsePlainObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const t = raw.trim();
    if (t.startsWith("{") && t.endsWith("}")) {
      try {
        const parsed = JSON.parse(t);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

const COLLAPSE_CHAR_LIMIT = 420;

function CollapsibleContentCard({
  label,
  content,
  emptyText = "—",
}: {
  label: string;
  content: string | null | undefined;
  emptyText?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const text = (content ?? "").trim();

  useEffect(() => {
    setExpanded(false);
  }, [text]);

  if (!text) {
    return (
      <div className="lf-io-section">
        <div className="lf-io-label">{label}</div>
        <div className="lf-io-box lf-io-empty">{emptyText}</div>
      </div>
    );
  }

  const needsTruncate = text.length > COLLAPSE_CHAR_LIMIT;
  const shown =
    needsTruncate && !expanded ? text.slice(0, COLLAPSE_CHAR_LIMIT) : text;
  const hiddenChars = text.length - COLLAPSE_CHAR_LIMIT;

  return (
    <div className="lf-io-section">
      <div className="lf-io-label">{label}</div>
      <div className="lf-io-box">
        <pre className="lf-io-pre">{shown}</pre>
        {needsTruncate && (
          <button
            type="button"
            className="lf-expand-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded
              ? "收起"
              : `... 展开 (${formatNumber(hiddenChars)} more characters)`}
          </button>
        )}
      </div>
    </div>
  );
}

interface ThreadToolStep {
  id: string;
  toolCallId: string;
  toolName: string;
  businessName: string | null;
  status: "running" | "done" | "error";
  durationMs?: number;
  startMs?: number;
  spanId?: string;
  childSpans?: ParsedSpan[];
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

type ThreadTimelineItem =
  | { kind: "tool"; startMs: number; order: number; step: ThreadToolStep }
  | { kind: "llm"; startMs: number; order: number; span: ParsedSpan; stepIndex: number };

function BraintrustToolCard({
  step,
  review,
  onAnnotate,
  onLocateInSpanTree,
}: {
  step: ThreadToolStep;
  review: StructuredAnnotationRecord | null;
  onAnnotate: () => void;
  onLocateInSpanTree?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const pill = review ? formatStructuredSummaryPill(review) : null;
  const paramObj = useMemo(() => parsePlainObject(step.input), [step.input]);
  const formattedInput = useMemo(() => formatPrettyContent(step.input), [step.input]);
  const formattedOutput = useMemo(() => formatPrettyContent(step.output), [step.output]);

  return (
    <div className={`bt-tool-card ${step.status === "error" ? "is-error" : ""}`}>
      <div className="bt-tool-header-row">
        <button
          type="button"
          className="bt-tool-header"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          <span className="bt-tool-icon" aria-hidden="true">
            ⬡
          </span>
          <span className="bt-tool-titles">
            <span className="bt-tool-primary">
              {step.businessName ?? step.toolName}
            </span>
            {step.businessName && (
              <code className="bt-tool-tech">{step.toolName}</code>
            )}
          </span>
          {step.durationMs !== undefined && (
            <span className="bt-tool-dur">
              {step.durationMs === 0 && step.toolName === "loadSkill"
                ? "内置手册"
                : formatDuration(step.durationMs)}
            </span>
          )}
          <span className="bt-tool-chevron">{expanded ? "▴" : "▾"}</span>
        </button>

        <div className="bt-tool-header-right">
          {pill && (
            <button
              type="button"
              className={`ann-summary-pill tone-${pill.tone}`}
              onClick={onAnnotate}
              title={review?.note || pill.text}
            >
              <span className="ann-summary-dot" />
              <span>{pill.text}</span>
            </button>
          )}
          <button
            type="button"
            className="hover-annotate-btn"
            onClick={onAnnotate}
            aria-label={`标注 ${step.toolName}`}
          >
            标注
          </button>
        </div>
      </div>

      {review?.note && (
        <div className="bt-tool-ann-note">
          <span className="bt-ann-note-label">期望改法：</span>
          <span>{review.note}</span>
        </div>
      )}

      {expanded && (
        <div className="bt-tool-body">
          <div className="bt-call-id">{step.toolCallId}</div>

          {paramObj && Object.keys(paramObj).length > 0 ? (
            <div className="bt-kv-block">
              <div className="bt-sub-label">Parameters</div>
              <div className="bt-kv-list">
                {Object.entries(paramObj).map(([k, v]) => (
                  <div key={k} className="bt-kv-item">
                    <span className="bt-kv-key">{k}</span>
                    <span className="bt-kv-val">
                      {typeof v === "string" ||
                      typeof v === "number" ||
                      typeof v === "boolean"
                        ? String(v)
                        : JSON.stringify(v)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : formattedInput ? (
            <CollapsibleContentCard label="Parameters" content={formattedInput} />
          ) : null}

          {formattedOutput && (
            <CollapsibleContentCard label="Result" content={formattedOutput} />
          )}

          {step.childSpans && step.childSpans.length > 0 && (
            <div className="bt-kv-block">
              <div className="bt-sub-label">Internal Sub-Spans ({step.childSpans.length})</div>
              <div className="bt-kv-list">
                {step.childSpans.map((child) => (
                  <div key={child.spanId} className="bt-kv-item">
                    <span className="bt-kv-key">{child.name}</span>
                    <span className="bt-kv-val">
                      {formatDuration(child.durationMs)}
                      {child.attributes["http.response.status_code"] !== undefined
                        ? ` · HTTP ${String(child.attributes["http.response.status_code"])}`
                        : ""}
                      {child.attributes["server.address"]
                        ? ` · ${String(child.attributes["server.address"])}`
                        : ""}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step.errorText && (
            <div className="tool-error-box">{step.errorText}</div>
          )}

          {onLocateInSpanTree && step.spanId && (
            <div className="bt-tool-footer">
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={onLocateInSpanTree}
              >
                在 Span 树中查看 →
              </button>
              <code className="sap-span-chip">span {step.spanId.slice(0, 8)}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface TraceDrawerProps {
  config: AuthSessionInfo;
  runId: string;
  activeVersion?: PromptVersion;
  userPromptText?: string | null;
  assistantReplyText?: string | null;
  initialTraceId?: string | null;
  focusedSpanId?: string | null;
  liveUsage?: RunUsageRecord | null;
  liveTools?: UiToolCall[];
  sharedAnnotations?: GeaAnnotationItem[];
  width: number;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
  onClose: () => void;
  onTraceResolved?: (runId: string, traceId: string, parsedTrace?: ParsedTrace) => void;
  onAnnotationsChange?: (traceId: string, items: GeaAnnotationItem[]) => void;
  liveAddedBenchmarks?: LiveAddedBenchmarkEntry[];
  onBenchmarkAdded?: () => void;
  onOpenBenchmark?: () => void;
}

export function TraceDrawer({
  config,
  runId,
  activeVersion = "v3",
  userPromptText,
  assistantReplyText,
  initialTraceId,
  focusedSpanId,
  liveUsage,
  liveTools = [],
  sharedAnnotations,
  width,
  isExpanded = false,
  onToggleExpand,
  onClose,
  onTraceResolved,
  onAnnotationsChange,
  liveAddedBenchmarks,
  onBenchmarkAdded,
  onOpenBenchmark,
}: TraceDrawerProps) {
  const [activeTab, setActiveTab] = useState<TraceInspectorTab>(
    focusedSpanId ? "spans" : "thread",
  );
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [tracesUnsupportedStatus, setTracesUnsupportedStatus] = useState<number | null>(null);
  const [traceId, setTraceId] = useState<string | null>(initialTraceId ?? null);
  const [parsedTrace, setParsedTrace] = useState<ParsedTrace | null>(null);
  const [runUsage, setRunUsage] = useState<RunUsageRecord | null>(liveUsage ?? null);
  const [runFallback, setRunFallback] = useState<GeaRunDetail | null>(null);
  const [localAnnotations, setLocalAnnotations] = useState<GeaAnnotationItem[]>(
    sharedAnnotations ?? [],
  );

  // Langfuse Span Tree controls
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(
    focusedSpanId ?? null,
  );
  const [spanSearch, setSpanSearch] = useState("");
  const [showTimeline, setShowTimeline] = useState(false);
  const [metadataExpanded, setMetadataExpanded] = useState(false);

  // Unified structured editor + Benchmark action state
  const [editingTarget, setEditingTarget] = useState<AnnotationTargetRef | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [annError, setAnnError] = useState<string | null>(null);
  const [benchmarkBusy, setBenchmarkBusy] = useState(false);
  const [localAddedByTarget, setLocalAddedByTarget] = useState<
    Record<string, string>
  >({});
  const [fetchedLiveBenchmarks, setFetchedLiveBenchmarks] = useState<
    LiveAddedBenchmarkEntry[]
  >([]);

  // Keep unstable callback/object props in refs so useEffect NEVER re-fires on parent re-renders
  const initialTraceIdRef = useRef(initialTraceId ?? null);
  initialTraceIdRef.current = initialTraceId ?? null;
  const liveUsageRef = useRef(liveUsage ?? null);
  liveUsageRef.current = liveUsage ?? null;
  const onTraceResolvedRef = useRef(onTraceResolved);
  onTraceResolvedRef.current = onTraceResolved;
  const onAnnotationsChangeRef = useRef(onAnnotationsChange);
  onAnnotationsChangeRef.current = onAnnotationsChange;
  const lastLoadedRunIdRef = useRef<string | null>(null);
  const spanRowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (liveUsage) setRunUsage(liveUsage);
  }, [liveUsage]);

  useEffect(() => {
    if (sharedAnnotations) {
      setLocalAnnotations(sharedAnnotations);
    }
  }, [sharedAnnotations]);

  // Switch to Span Tree and highlight exact span when user clicks "在 Trace 中定位"
  useEffect(() => {
    if (focusedSpanId) {
      setSelectedSpanId(focusedSpanId);
      setActiveTab("spans");
      const row = spanRowRefs.current[focusedSpanId];
      row?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [focusedSpanId, parsedTrace]);

  // Strictly primitive effect dependencies ONLY: [runId, config.projectId, refreshNonce]
  useEffect(() => {
    let cancelled = false;
    const isNewRun = lastLoadedRunIdRef.current !== runId;
    lastLoadedRunIdRef.current = runId;

    if (isNewRun) {
      setInitialLoading(true);
      setIsRefreshing(false);
      setParsedTrace(null);
      setTraceId(initialTraceIdRef.current);
      setLocalAnnotations([]);
      setSelectedSpanId(focusedSpanId ?? null);
      setEditingTarget(null);
      setMetadataExpanded(false);
    } else {
      // Background/manual refresh: keep existing trace & spans mounted (zero flicker!)
      setIsRefreshing(true);
    }
    setTraceError(null);
    setTracesUnsupportedStatus(null);
    setAnnError(null);

    void (async () => {
      try {
        const [storedUsage, fallbackRun] = await Promise.all([
          liveUsageRef.current ? Promise.resolve(liveUsageRef.current) : getRunUsage(runId),
          getRun(runId),
        ]);
        if (cancelled) return;
        setRunUsage(storedUsage ?? liveUsageRef.current ?? null);
        setRunFallback(fallbackRun);

        const result = await loadTraceWithBoundedRetry({
          runId,
          knownTraceId: initialTraceIdRef.current,
          projectId: config.projectId,
          retryDelaysMs: DEFAULT_TRACE_RETRY_DELAYS_MS,
          isCancelled: () => cancelled,
          adapter: {
            listTracesByRunId: listTracesForRunOnce,
            getFullTrace,
            listAnnotations: listTraceAnnotations,
            getAnnotationContext,
            extractTraceId: (item) => item.traceId,
            extractSpanCount: (t) => t.summary.spanCount,
            extractSourceProjectId: (t) => t.summary.sourceProjectId,
          },
        });
        if (cancelled || result.status === "cancelled") return;

        if (result.status === "unsupported") {
          setTracesUnsupportedStatus(result.unsupportedStatus ?? 404);
          setTraceId(null);
          setParsedTrace(null);
          return;
        }

        if (result.status === "loaded" && result.traceId && result.parsedTrace) {
          setTraceId(result.traceId);
          setParsedTrace(result.parsedTrace);
          setLocalAnnotations(result.annotations);
          onTraceResolvedRef.current?.(runId, result.traceId, result.parsedTrace);
          onAnnotationsChangeRef.current?.(result.traceId, result.annotations);
        } else {
          setTraceId(result.traceId);
          if (result.parsedTrace) setParsedTrace(result.parsedTrace);
        }
      } catch (err) {
        if (!cancelled) {
          setTraceError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setInitialLoading(false);
          setIsRefreshing(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [runId, config.projectId, refreshNonce]);

  const annotations = sharedAnnotations ?? localAnnotations;

  const spanNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const span of parsedTrace?.spans ?? []) {
      map[span.spanId] = span.tool?.toolName ?? span.name;
    }
    return map;
  }, [parsedTrace]);

  const { structured: structuredReviews, other: otherAnnotations } = useMemo(
    () => groupTraceAnnotations(annotations, spanNameById),
    [annotations, spanNameById],
  );

  const selectedSpan: ParsedSpan | null = useMemo(() => {
    if (!selectedSpanId || !parsedTrace) return null;
    return parsedTrace.spans.find((s) => s.spanId === selectedSpanId) ?? null;
  }, [selectedSpanId, parsedTrace]);

  const editingExisting: StructuredAnnotationRecord | null = useMemo(() => {
    if (!editingTarget) return null;
    if (editingTarget.kind === "message") {
      return findStructuredReviewForMessage(structuredReviews);
    }
    return findStructuredReviewForToolStep(
      structuredReviews,
      editingTarget.toolName ?? "",
      editingTarget.spanId,
    );
  }, [editingTarget, structuredReviews]);

  const handleSaveStructured = async (
    target: AnnotationTargetRef,
    draft: StructuredAnnotationDraft,
  ) => {
    if (!traceId) {
      throw new Error("当前 Run 尚未生成 OTLP Trace，暂无法写入云端标注。");
    }
    setAnnError(null);
    const bodies = buildStructuredAnnotationBodies(draft, target);
    for (const body of bodies) {
      await upsertTraceAnnotation(traceId, body);
    }
    const refreshed = await listTraceAnnotations(traceId);
    setLocalAnnotations(refreshed);
    onAnnotationsChangeRef.current?.(traceId, refreshed);
  };

  const handleDeleteIds = async (key: string, annotationIds: string[]) => {
    if (!traceId || annotationIds.length === 0) return;
    setDeletingKey(key);
    setAnnError(null);
    try {
      for (const id of annotationIds) {
        await deleteTraceAnnotation(traceId, id);
      }
      const idSet = new Set(annotationIds);
      const next = annotations.filter((item) => !idSet.has(item.id));
      setLocalAnnotations(next);
      onAnnotationsChangeRef.current?.(traceId, next);
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingKey(null);
    }
  };

  // Hydrate existing user-added benchmark cases when drawer mounts before BenchmarkView is opened
  useEffect(() => {
    if (liveAddedBenchmarks !== undefined) return;
    let cancelled = false;
    void getBenchmarkEvolution().then((payload) => {
      if (!cancelled && payload?.liveAddedCases) {
        setFetchedLiveBenchmarks(payload.liveAddedCases);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [liveAddedBenchmarks]);

  const effectiveLiveBenchmarks = liveAddedBenchmarks ?? fetchedLiveBenchmarks;
  const currentBenchmarkTargetKey = `${activeVersion}:${runId}:${traceId ?? ""}:${selectedSpan?.spanId ?? ""}`;
  const benchmarkAddedId = useMemo(() => {
    if (localAddedByTarget[currentBenchmarkTargetKey]) {
      return localAddedByTarget[currentBenchmarkTargetKey]!;
    }
    const currentSpanId = selectedSpan?.spanId ?? null;
    const match = effectiveLiveBenchmarks.find((entry) => {
      if (entry.agentVersion !== activeVersion) return false;
      if ((entry.spanId ?? null) !== currentSpanId) return false;
      const sameTrace = Boolean(traceId) && entry.traceId === traceId;
      const sameRun = Boolean(runId) && entry.runId === runId;
      return sameTrace || sameRun;
    });
    return match?.id ?? null;
  }, [
    localAddedByTarget,
    currentBenchmarkTargetKey,
    effectiveLiveBenchmarks,
    activeVersion,
    selectedSpan?.spanId,
    traceId,
    runId,
  ]);

  const handleAddToBenchmark = async () => {
    if (benchmarkBusy) return;
    setBenchmarkBusy(true);
    setAnnError(null);
    try {
      const spanTitle = selectedSpan
        ? getSpanDisplayTitle(selectedSpan).primary
        : "整轮回复";
      const res = await addTraceToBenchmark({
        traceId,
        runId,
        spanId: selectedSpan?.spanId ?? null,
        agentVersion: activeVersion,
        title: `${activeVersion.toUpperCase()} · ${spanTitle}`,
        input:
          selectedSpan?.tool?.argsPreview ??
          selectedSpan?.inputPreview ??
          userPromptText ??
          "",
        output:
          selectedSpan?.tool?.resultPreview ??
          selectedSpan?.outputPreview ??
          assistantReplyText ??
          "",
      });
      setLocalAddedByTarget((prev) => ({
        ...prev,
        [currentBenchmarkTargetKey]: res.entry.id,
      }));
      onBenchmarkAdded?.();
    } catch (err) {
      setAnnError(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchmarkBusy(false);
    }
  };

  // Resolve real Token + Prompt Cache metrics honestly (SSE data-run-usage > OTel cache attrs > Run totalUsage)
  const displayInTokens =
    runUsage?.totalUsage?.inputTokens ??
    runFallback?.usage?.totalUsage?.inputTokens ??
    (parsedTrace?.summary.otelHasTokenData ? parsedTrace.summary.otelInputTokens : null);
  const displayOutTokens =
    runUsage?.totalUsage?.outputTokens ??
    runFallback?.usage?.totalUsage?.outputTokens ??
    (parsedTrace?.summary.otelHasTokenData ? parsedTrace.summary.otelOutputTokens : null);
  const displayTotalTokens =
    runUsage?.totalUsage?.totalTokens ??
    runFallback?.usage?.totalUsage?.totalTokens ??
    (displayInTokens !== null && displayOutTokens !== null
      ? displayInTokens + displayOutTokens
      : null);

  const sseCache = runUsage?.promptCache?.hasCacheMetrics ? runUsage.promptCache : null;
  const runCacheRead =
    runFallback?.usage?.totalUsage?.cacheReadTokens ??
    runFallback?.usage?.totalUsage?.inputTokenDetails?.cacheReadTokens ??
    null;
  const runCacheWrite =
    runFallback?.usage?.totalUsage?.cacheWriteTokens ??
    runFallback?.usage?.totalUsage?.inputTokenDetails?.cacheWriteTokens ??
    null;

  const effectiveCacheRead =
    sseCache?.cacheReadTokens ??
    parsedTrace?.summary.otelCacheReadTokens ??
    runCacheRead;
  const effectiveCacheWrite =
    sseCache?.cacheWriteTokens ??
    parsedTrace?.summary.otelCacheWriteTokens ??
    runCacheWrite;
  const effectiveCacheRate =
    sseCache?.cacheHitRate ??
    (effectiveCacheRead !== null && displayInTokens && displayInTokens > 0
      ? effectiveCacheRead / displayInTokens
      : null);
  const cacheSourceLabel = sseCache
    ? "Live SSE data-run-usage"
    : parsedTrace?.summary.otelCacheReadTokens !== null &&
        parsedTrace?.summary.otelCacheReadTokens !== undefined
      ? "OTel gen_ai.usage.cache_read"
      : runCacheRead !== null
        ? "Run totalUsage"
        : null;

  // Build Braintrust Thread chronological timeline (LLM generation steps + Tool calls + nested sub-spans)
  const threadTools: ThreadToolStep[] = useMemo(() => {
    const allSpans = parsedTrace?.spans ?? [];
    const toolSpans = allSpans.filter((s) => s.category === "tool" && s.tool);
    const childrenByParent = new Map<string, ParsedSpan[]>();
    for (const sp of allSpans) {
      if (!sp.parentSpanId) continue;
      const list = childrenByParent.get(sp.parentSpanId) ?? [];
      list.push(sp);
      childrenByParent.set(sp.parentSpanId, list);
    }

    const used = new Set<string>();
    const merged: ThreadToolStep[] = liveTools.map((t, idx) => {
      let matched = toolSpans.find(
        (s) => !used.has(s.spanId) && s.tool?.toolCallId === t.toolCallId,
      );
      if (!matched) {
        matched = toolSpans.find(
          (s) =>
            !used.has(s.spanId) &&
            s.tool?.toolName.toLowerCase() === t.toolName.toLowerCase(),
        );
      }
      if (matched) used.add(matched.spanId);
      return {
        id: `${t.toolCallId}-${idx}`,
        toolCallId: t.toolCallId,
        toolName: t.toolName,
        businessName: getBusinessStepName(t.toolName),
        status: t.status,
        durationMs: matched?.durationMs,
        startMs: matched?.startMs,
        spanId: matched?.spanId,
        childSpans: matched ? childrenByParent.get(matched.spanId) : undefined,
        input: t.input !== undefined ? t.input : matched?.tool?.argsPreview,
        output: t.output !== undefined ? t.output : matched?.tool?.resultPreview,
        errorText: t.errorText,
      };
    });

    for (const s of toolSpans) {
      if (used.has(s.spanId)) continue;
      const toolName = s.tool?.toolName ?? s.name;
      merged.push({
        id: s.spanId,
        toolCallId: s.tool?.toolCallId ?? s.spanId,
        toolName,
        businessName: getBusinessStepName(toolName),
        status: s.statusCode === "error" ? "error" : "done",
        durationMs: s.durationMs,
        startMs: s.startMs,
        spanId: s.spanId,
        childSpans: childrenByParent.get(s.spanId),
        input: s.tool?.argsPreview,
        output: s.tool?.resultPreview,
        errorText: s.statusCode === "error" ? (s.statusMessage ?? "Error") : undefined,
      });
    }
    return merged;
  }, [liveTools, parsedTrace]);

  const threadTimeline: ThreadTimelineItem[] = useMemo(() => {
    const items: ThreadTimelineItem[] = [];
    const llmSpans = (parsedTrace?.spans ?? []).filter(
      (s) => s.category === "llm",
    );
    llmSpans.forEach((span, idx) => {
      items.push({
        kind: "llm",
        startMs: span.startMs,
        order: idx,
        span,
        stepIndex: idx + 1,
      });
    });
    threadTools.forEach((step, idx) => {
      items.push({
        kind: "tool",
        startMs: step.startMs ?? Number.MAX_SAFE_INTEGER - (1000 - idx),
        order: 10_000 + idx,
        step,
      });
    });
    items.sort((a, b) => a.startMs - b.startMs || a.order - b.order);
    return items;
  }, [parsedTrace, threadTools]);

  const filteredSpans = useMemo(() => {
    const all = parsedTrace?.spans ?? [];
    const q = spanSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter((s) => {
      const title = getSpanDisplayTitle(s);
      return (
        title.primary.toLowerCase().includes(q) ||
        (title.secondary?.toLowerCase().includes(q) ?? false) ||
        s.name.toLowerCase().includes(q) ||
        (s.llm?.model?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [parsedTrace, spanSearch]);

  const deepLink = traceId
    ? buildGeaTraceDeepLink(
        config,
        traceId,
        runId,
        parsedTrace?.summary.sourceProjectId ?? null,
      )
    : null;

  const totalTraceMs = Math.max(parsedTrace?.summary.totalDurationMs ?? 1, 1);
  const totalAnnCount = structuredReviews.length + otherAnnotations.length;
  const wholeTurnReview = findStructuredReviewForMessage(structuredReviews);
  const wholeTurnPill = wholeTurnReview
    ? formatStructuredSummaryPill(wholeTurnReview)
    : null;

  const openAnnotateForCurrentSelection = () => {
    if (activeTab === "spans" && selectedSpan) {
      setEditingTarget({
        kind: "tool",
        toolName: selectedSpan.tool?.toolName ?? selectedSpan.name,
        spanId: selectedSpan.spanId,
      });
    } else {
      setEditingTarget({ kind: "message" });
    }
  };

  // Detail content for Langfuse right pane (either selected span or whole trace root)
  const detailTitle = selectedSpan
    ? getSpanDisplayTitle(selectedSpan)
    : { primary: parsedTrace?.meta.name || "Whole Trace", secondary: traceId ? `trace ${traceId.slice(0, 10)}` : null };
  const detailDotClass = selectedSpan ? `dot-${selectedSpan.category}` : "dot-agent";
  const detailInput = selectedSpan
    ? selectedSpan.tool?.argsPreview ?? selectedSpan.inputPreview ?? null
    : userPromptText ?? parsedTrace?.spans[0]?.inputPreview ?? null;
  const detailOutput = selectedSpan
    ? selectedSpan.tool?.resultPreview ?? selectedSpan.outputPreview ?? null
    : assistantReplyText ?? parsedTrace?.spans[0]?.outputPreview ?? null;
  const detailMetadataEntries = useMemo(() => {
    if (selectedSpan) {
      return Object.entries(selectedSpan.attributes);
    }
    if (!parsedTrace) return [];
    return Object.entries({
      traceId: parsedTrace.meta.traceId,
      runId: parsedTrace.summary.runId ?? runId,
      environment: parsedTrace.meta.environment ?? config.agentEnvironment,
      spanCount: parsedTrace.summary.spanCount,
      models: parsedTrace.summary.models.join(", ") || "—",
    });
  }, [selectedSpan, parsedTrace, runId, config.agentEnvironment]);

  const compactionSpans = parsedTrace?.summary.compactionSpans ?? [];
  const sseCompactions = runUsage?.compactionEvents ?? [];

  return (
    <aside className="trace-drawer" style={{ width: `${width}px` }}>
      {/* Clean Braintrust x Langfuse Top Header */}
      <header className="ti-topbar">
        <div className="ti-mode-tabs" role="tablist" aria-label="Trace 检视模式">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "thread"}
            className={`ti-mode-tab ${activeTab === "thread" ? "active" : ""}`}
            onClick={() => setActiveTab("thread")}
          >
            Thread
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "spans"}
            className={`ti-mode-tab ${activeTab === "spans" ? "active" : ""}`}
            onClick={() => setActiveTab("spans")}
          >
            Span 树
            {parsedTrace ? <span className="ti-tab-count">{parsedTrace.summary.spanCount}</span> : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "annotations"}
            className={`ti-mode-tab ${activeTab === "annotations" ? "active" : ""}`}
            onClick={() => setActiveTab("annotations")}
          >
            标注 ({totalAnnCount})
          </button>
        </div>

        <div className="ti-top-actions">
          <button
            type="button"
            className="btn-dark btn-xs"
            onClick={() => {
              if (benchmarkAddedId) {
                onOpenBenchmark?.();
              } else {
                void handleAddToBenchmark();
              }
            }}
            disabled={benchmarkBusy}
            title={
              benchmarkAddedId
                ? "已加入 Benchmark 评测集，点击前往 Benchmark 视图查看"
                : "将当前 Trace/Span 加入 Benchmark 评测集"
            }
          >
            {benchmarkAddedId
              ? "✓ 已加入 · 查看 Benchmark"
              : benchmarkBusy
                ? "加入中..."
                : "+ 加入 Benchmark"}
          </button>
          <button
            type="button"
            className="btn-outline btn-xs"
            onClick={openAnnotateForCurrentSelection}
          >
            标注
          </button>
          {deepLink && (
            <a
              href={deepLink}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-icon ti-icon-btn"
              title="Open in GEA Platform"
              aria-label="Open in GEA Platform"
            >
              ↗
            </a>
          )}
          <button
            type="button"
            className="btn-icon ti-icon-btn"
            onClick={() => setRefreshNonce((n) => n + 1)}
            disabled={initialLoading || isRefreshing}
            title="Refresh Trace"
            aria-label="Refresh Trace"
          >
            {isRefreshing ? "…" : "↻"}
          </button>
          {onToggleExpand && (
            <button
              type="button"
              className="btn-icon ti-icon-btn"
              onClick={onToggleExpand}
              title={isExpanded ? "恢复默认宽度" : "宽屏检视（适合演讲大屏）"}
              aria-label="Toggle wide trace inspector"
            >
              {isExpanded ? "⇥" : "⇤"}
            </button>
          )}
          <button
            type="button"
            className="btn-icon ti-icon-btn"
            onClick={onClose}
            aria-label="Close Trace Drawer"
          >
            ×
          </button>
        </div>
      </header>

      {/* Restrained 1-Line Telemetry Pill Strip */}
      <div className="ti-metric-strip">
        <span className="ti-metric-pill">
          <span className="ti-metric-k">版本</span>
          <strong>{activeVersion}</strong>
        </span>
        {parsedTrace && (
          <span className="ti-metric-pill">
            <span className="ti-metric-k">耗时</span>
            <strong>{formatDuration(parsedTrace.summary.totalDurationMs)}</strong>
          </span>
        )}
        {(displayInTokens !== null || displayOutTokens !== null) && (
          <span className="ti-metric-pill">
            <span className="ti-metric-k">Token</span>
            <strong>
              {formatNumber(displayInTokens)} → {formatNumber(displayOutTokens)}
            </strong>
            {displayTotalTokens !== null && (
              <span className="ti-metric-dim"> (Σ {formatNumber(displayTotalTokens)})</span>
            )}
          </span>
        )}
        {effectiveCacheRead !== null ? (
          <span
            className="ti-metric-pill pill-cache-hit"
            title={`Prompt Cache 来源: ${cacheSourceLabel ?? "GEA"}${
              effectiveCacheWrite !== null
                ? ` · Write ${formatNumber(effectiveCacheWrite)}`
                : ""
            }`}
          >
            <span className="ti-metric-k">Cache</span>
            <strong>
              {formatNumber(effectiveCacheRead)}
              {effectiveCacheRate !== null ? ` (${formatPercent(effectiveCacheRate)})` : ""}
            </strong>
          </span>
        ) : (
          <span
            className="ti-metric-pill ti-metric-muted"
            title="OTel Span 尚未上报 cache_read 属性，且此轮未捕获 SSE data-run-usage"
          >
            Cache —
          </span>
        )}
        {(compactionSpans.length > 0 || sseCompactions.length > 0) && (
          <span className="ti-metric-pill pill-compaction">
            Compaction {compactionSpans.length || sseCompactions.length}x
          </span>
        )}
      </div>

      {/* Inline Unified StructuredAnnotationPopover host (when triggered from topbar / thread / span) */}
      {editingTarget && (
        <div className="ti-popover-banner">
          <StructuredAnnotationPopover
            target={editingTarget}
            existing={editingExisting}
            onSave={(draft) => handleSaveStructured(editingTarget, draft)}
            onDelete={(ids) =>
              handleDeleteIds(editingExisting?.targetKey ?? "editing", ids)
            }
            onClose={() => setEditingTarget(null)}
          />
        </div>
      )}

      {annError && (
        <div className="ti-inline-alert">
          <div className="ann-notice ann-notice-err">{annError}</div>
        </div>
      )}

      {/* Main Content Body */}
      <div className={`ti-body ${activeTab === "spans" ? "is-split" : ""}`}>
        {activeTab === "thread" && (
          <div className="bt-thread-scroll">
            {userPromptText && (
              <div className="bt-turn-block bt-turn-user">
                <div className="bt-role-label bt-role-right">User</div>
                <div className="bt-user-bubble">{userPromptText}</div>
              </div>
            )}

            <div className="bt-turn-block">
              <div className="bt-role-label">Assistant · 执行轨迹与最终回复</div>

              {threadTimeline.length > 0 && (
                <div className="bt-tool-stack">
                  {threadTimeline.map((item) => {
                    if (item.kind === "llm") {
                      const sp = item.span;
                      return (
                        <button
                          key={`llm-${sp.spanId}`}
                          type="button"
                          className="bt-llm-step-row"
                          onClick={() => {
                            setSelectedSpanId(sp.spanId);
                            setActiveTab("spans");
                          }}
                          title="点击在 Span 树中查看该 LLM 调用详情"
                        >
                          <span className="bt-llm-dot" />
                          <span className="bt-llm-title">
                            LLM 推理 #{item.stepIndex}
                          </span>
                          <code className="bt-llm-model">
                            {sp.llm?.model ?? sp.name}
                          </code>
                          {(sp.llm?.inputTokens !== null ||
                            sp.llm?.outputTokens !== null) && (
                            <span className="bt-llm-tokens">
                              {formatNumber(sp.llm?.inputTokens)} →{" "}
                              {formatNumber(sp.llm?.outputTokens)} tok
                            </span>
                          )}
                          <span className="bt-llm-dur">
                            {formatDuration(sp.durationMs)}
                          </span>
                        </button>
                      );
                    }
                    const step = item.step;
                    const review = findStructuredReviewForToolStep(
                      structuredReviews,
                      step.toolName,
                      step.spanId,
                    );
                    return (
                      <BraintrustToolCard
                        key={step.id}
                        step={step}
                        review={review}
                        onAnnotate={() =>
                          setEditingTarget({
                            kind: "tool",
                            toolName: step.toolName,
                            spanId: step.spanId ?? null,
                          })
                        }
                        onLocateInSpanTree={
                          step.spanId
                            ? () => {
                                setSelectedSpanId(step.spanId!);
                                setActiveTab("spans");
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              )}

              {compactionSpans.length > 0 && (
                <div className="bt-compaction-stack">
                  {compactionSpans.map((span) => {
                    const c = span.compaction!;
                    return (
                      <div key={span.spanId} className="bt-compaction-node">
                        <div className="bt-compaction-top">
                          <span className="bt-cmp-dot" />
                          <strong>Context Compaction</strong>
                          <span className="bt-cmp-meta">
                            {c.outcome ?? "applied"} · {formatDuration(span.durationMs)}
                          </span>
                        </div>
                        <div className="bt-cmp-stats">
                          <span>
                            Tokens: {formatNumber(c.tokensEstimate)} →{" "}
                            <strong>{formatNumber(c.retainedEstimate)}</strong>
                          </span>
                          <span>
                            Messages: {formatNumber(c.compactedCount)} →{" "}
                            <strong>{formatNumber(c.outputCount)}</strong>
                          </span>
                          {c.groupsPreserved !== null && (
                            <span>Groups preserved: {c.groupsPreserved}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {assistantReplyText && (
                <div className="bt-assistant-reply-card">
                  <div className="bt-reply-markdown">
                    <MarkdownContent content={assistantReplyText} />
                  </div>
                  <div className="bt-reply-footer">
                    <div className="bt-reply-ann-left">
                      {wholeTurnPill && (
                        <button
                          type="button"
                          className={`ann-summary-pill tone-${wholeTurnPill.tone}`}
                          onClick={() => setEditingTarget({ kind: "message" })}
                        >
                          <span className="ann-summary-dot" />
                          <span>{wholeTurnPill.text}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="hover-annotate-btn"
                        onClick={() => setEditingTarget({ kind: "message" })}
                      >
                        标注
                      </button>
                    </div>
                    {parsedTrace && (
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        onClick={() => setActiveTab("spans")}
                      >
                        查看完整 Span 树 ({parsedTrace.summary.spanCount}) →
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!parsedTrace && initialLoading && (
                <div className="ti-subtle-status">
                  <div className="spinner" />
                  <span>正在加载 OTLP Trace 与标注...</span>
                </div>
              )}
              {!parsedTrace && !initialLoading && tracesUnsupportedStatus && (
                <p className="drawer-footer-note">
                  当前后端未开放 <code>/api/v1/traces</code>（HTTP {tracesUnsupportedStatus}）；上方实时对话步骤与 Token/Cache 数据仍完整展示。
                </p>
              )}
              {!parsedTrace && !initialLoading && traceError && (
                <div className="drawer-error">
                  <strong>Trace 加载失败</strong>
                  <p>{traceError}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === "spans" && (
          <>
            {initialLoading && !parsedTrace ? (
              <div className="ti-empty-center">
                <div className="spinner" />
                <span>Loading OTLP spans from <code>/api/v1/traces</code>...</span>
              </div>
            ) : !parsedTrace ? (
              <div className="ti-empty-center">
                <p className="muted-text">
                  {tracesUnsupportedStatus
                    ? `/api/v1/traces returned HTTP ${tracesUnsupportedStatus}`
                    : traceError || `OTLP trace 尚未入库 (run_id=${runId.slice(0, 8)}…)`}
                </p>
                <button
                  type="button"
                  className="btn-outline btn-xs"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                >
                  重试加载
                </button>
              </div>
            ) : (
              <div className="lf-split">
                {/* Langfuse Left Pane (~38%): Search + Timeline toggle + 2-line Hierarchy Tree */}
                <div className="lf-left-pane">
                  <div className="lf-tree-toolbar">
                    <input
                      type="search"
                      className="lf-search-input"
                      placeholder="Search spans..."
                      value={spanSearch}
                      onChange={(e) => setSpanSearch(e.target.value)}
                    />
                    <button
                      type="button"
                      className={`lf-timeline-btn ${showTimeline ? "active" : ""}`}
                      onClick={() => setShowTimeline((v) => !v)}
                      aria-pressed={showTimeline}
                    >
                      Timeline
                    </button>
                  </div>

                  <div className="lf-tree-list" role="tree" aria-label="OTLP Span 树">
                    <button
                      type="button"
                      className={`lf-tree-row ${selectedSpanId === null ? "selected" : ""}`}
                      onClick={() => setSelectedSpanId(null)}
                    >
                      <div className="lf-row-line1">
                        <span className="lf-dot dot-root" />
                        <span className="lf-row-name">
                          {parsedTrace.meta.name || "Whole Trace"}
                        </span>
                        {wholeTurnPill && (
                          <span className={`lf-mini-pill tone-${wholeTurnPill.tone}`}>
                            {judgmentByLabel(wholeTurnReview!.label).title}
                          </span>
                        )}
                      </div>
                      <div className="lf-row-line2">
                        <span className="lf-lat">
                          {formatDuration(parsedTrace.summary.totalDurationMs)}
                        </span>
                        {displayInTokens !== null && displayOutTokens !== null && (
                          <span>
                            {formatNumber(displayInTokens)} → {formatNumber(displayOutTokens)}
                            {displayTotalTokens !== null
                              ? ` (Σ ${formatNumber(displayTotalTokens)})`
                              : ""}
                          </span>
                        )}
                      </div>
                    </button>

                    {filteredSpans.map((span) => {
                      const title = getSpanDisplayTitle(span);
                      const spanReview = structuredReviews.find(
                        (r) => r.spanId === span.spanId,
                      );
                      const leftPct = Math.min(
                        96,
                        Math.max(0, (span.relativeStartMs / totalTraceMs) * 100),
                      );
                      const widthPct = Math.min(
                        100 - leftPct,
                        Math.max(3, (span.durationMs / totalTraceMs) * 100),
                      );
                      const isSlow = span.durationMs >= 5000;
                      const llmIn = span.llm?.inputTokens ?? null;
                      const llmOut = span.llm?.outputTokens ?? null;
                      const llmSum =
                        llmIn !== null && llmOut !== null ? llmIn + llmOut : null;

                      return (
                        <button
                          key={span.spanId}
                          ref={(el) => {
                            spanRowRefs.current[span.spanId] = el;
                          }}
                          type="button"
                          className={`lf-tree-row ${
                            selectedSpanId === span.spanId ? "selected" : ""
                          }`}
                          style={{
                            paddingLeft: `${12 + Math.min(span.depth + 1, 6) * 15}px`,
                          }}
                          onClick={() => setSelectedSpanId(span.spanId)}
                        >
                          <div className="lf-row-line1">
                            <span className={`lf-dot dot-${span.category}`} />
                            <span className="lf-row-name">
                              {title.primary}
                            </span>
                            {span.statusCode === "error" && (
                              <span className="lf-error-badge">ERROR</span>
                            )}
                            {spanReview && (
                              <span
                                className={`lf-mini-pill tone-${judgmentByLabel(spanReview.label).tone}`}
                              >
                                {judgmentByLabel(spanReview.label).title}
                              </span>
                            )}
                          </div>
                          <div className="lf-row-line2">
                            <span className={`lf-lat ${isSlow ? "is-slow" : ""}`}>
                              {formatDuration(span.durationMs)}
                            </span>
                            {llmIn !== null && llmOut !== null && (
                              <span>
                                {formatNumber(llmIn)} → {formatNumber(llmOut)}
                                {llmSum !== null ? ` (Σ ${formatNumber(llmSum)})` : ""}
                              </span>
                            )}
                            {span.compaction && (
                              <span>
                                {formatNumber(span.compaction.tokensEstimate)} →{" "}
                                {formatNumber(span.compaction.retainedEstimate)} tok
                              </span>
                            )}
                          </div>
                          {showTimeline && (
                            <div className="lf-gantt-track" aria-hidden="true">
                              <span
                                className={`lf-gantt-bar wf-${span.category}`}
                                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                              />
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Langfuse Right Pane (~62%): Selected Span Header + Clean Input/Output + Collapsible Metadata */}
                <div className="lf-right-pane">
                  <div className="lf-detail-header">
                    <div className="lf-detail-title-wrap">
                      <span className={`lf-dot ${detailDotClass}`} />
                      <h3 className="lf-detail-title">{detailTitle.primary}</h3>
                      {detailTitle.secondary && (
                        <code className="lf-detail-sub">{detailTitle.secondary}</code>
                      )}
                    </div>
                  </div>

                  <div className="lf-detail-pills">
                    <span className="lf-pill">
                      Latency:{" "}
                      <strong>
                        {formatDuration(
                          selectedSpan
                            ? selectedSpan.durationMs
                            : parsedTrace.summary.totalDurationMs,
                        )}
                      </strong>
                    </span>
                    {selectedSpan?.llm?.model && (
                      <span className="lf-pill">
                        Model: <strong>{selectedSpan.llm.model}</strong>
                      </span>
                    )}
                    {selectedSpan?.llm &&
                      (selectedSpan.llm.inputTokens !== null ||
                        selectedSpan.llm.outputTokens !== null) && (
                        <span className="lf-pill">
                          Tokens:{" "}
                          <strong>
                            {formatNumber(selectedSpan.llm.inputTokens)} →{" "}
                            {formatNumber(selectedSpan.llm.outputTokens)}
                          </strong>
                        </span>
                      )}
                    {selectedSpan?.llm?.cacheReadTokens !== null &&
                      selectedSpan?.llm?.cacheReadTokens !== undefined && (
                        <span className="lf-pill pill-cache-hit">
                          Cache Read: <strong>{formatNumber(selectedSpan.llm.cacheReadTokens)}</strong>
                        </span>
                      )}
                    {selectedSpan && (
                      <span className="lf-pill">
                        Span: <code>{selectedSpan.spanId.slice(0, 8)}</code>
                      </span>
                    )}
                  </div>

                  {selectedSpan?.compaction && (
                    <div className="bt-compaction-node">
                      <div className="bt-compaction-top">
                        <span className="bt-cmp-dot" />
                        <strong>Context Compaction</strong>
                        <span className="bt-cmp-meta">
                          trigger: {selectedSpan.compaction.trigger ?? "auto"} ·{" "}
                          {selectedSpan.compaction.outcome ?? "applied"}
                        </span>
                      </div>
                      <div className="bt-cmp-stats">
                        <span>
                          Tokens: {formatNumber(selectedSpan.compaction.tokensEstimate)} →{" "}
                          <strong>{formatNumber(selectedSpan.compaction.retainedEstimate)}</strong>
                        </span>
                        <span>
                          Messages: {formatNumber(selectedSpan.compaction.compactedCount)} →{" "}
                          <strong>{formatNumber(selectedSpan.compaction.outputCount)}</strong>
                        </span>
                        {selectedSpan.compaction.retainedBudget !== null && (
                          <span>Budget: {formatNumber(selectedSpan.compaction.retainedBudget)}</span>
                        )}
                      </div>
                    </div>
                  )}

                  <CollapsibleContentCard
                    label="Input"
                    content={formatPrettyContent(detailInput)}
                    emptyText="No input payload captured on this span."
                  />

                  <CollapsibleContentCard
                    label="Output"
                    content={formatPrettyContent(detailOutput)}
                    emptyText="No output payload captured on this span."
                  />

                  {/* Bottom Collapsible Metadata / Raw JSON (Collapsed by default!) */}
                  <div className="lf-metadata-section">
                    <button
                      type="button"
                      className="lf-metadata-toggle"
                      onClick={() => setMetadataExpanded((v) => !v)}
                      aria-expanded={metadataExpanded}
                    >
                      <span className="lf-io-label">Metadata</span>
                      <span className="lf-metadata-count">
                        {"{"} {detailMetadataEntries.length} items {metadataExpanded ? "▴" : "▾"} {"}"}
                      </span>
                    </button>
                    {metadataExpanded && (
                      <div className="lf-metadata-box">
                        {detailMetadataEntries.length === 0 ? (
                          <span className="muted-text">No attributes.</span>
                        ) : (
                          detailMetadataEntries.map(([k, v]) => (
                            <div key={k} className="lf-meta-row">
                              <span className="lf-meta-key">{k}:</span>
                              <span className="lf-meta-val">
                                {typeof v === "string" ? `"${v}"` : JSON.stringify(v)}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === "annotations" && (
          <div className="ti-ann-scroll">
            {totalAnnCount === 0 ? (
              <div className="ti-empty-center">
                <p className="muted-text">
                  暂无标注。可在左侧对话、Thread 工具卡片或点击右上角「标注」提交结构化调优反馈。
                </p>
                <button
                  type="button"
                  className="btn-outline btn-xs"
                  onClick={() => setEditingTarget({ kind: "message" })}
                >
                  + 新增整轮标注
                </button>
              </div>
            ) : (
              <div className="ti-ann-list">
                {structuredReviews.map((rev) => {
                  const opt = judgmentByLabel(rev.label);
                  const biz = rev.toolName ? getBusinessStepName(rev.toolName) : null;
                  return (
                    <div key={rev.targetKey} className="drawer-ann-card">
                      <div className="ann-item-top">
                        <div className="ann-item-badges">
                          <span className={`ann-summary-pill static tone-${opt.tone}`}>
                            <span className="ann-summary-dot" />
                            <span>{opt.title}</span>
                          </span>
                          {rev.kind === "tool" ? (
                            <button
                              type="button"
                              className="ann-target-chip clickable"
                              onClick={() => {
                                if (rev.spanId) {
                                  setSelectedSpanId(rev.spanId);
                                  setActiveTab("spans");
                                }
                              }}
                              title="在 Span 树中定位"
                            >
                              {biz ? `${biz} · ${rev.toolName}` : `工具调用 · ${rev.toolName ?? "step"}`}
                            </button>
                          ) : (
                            <span className="ann-target-chip">整轮回复</span>
                          )}
                        </div>
                        <div className="drawer-ann-actions">
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() =>
                              setEditingTarget({
                                kind: rev.kind,
                                toolName: rev.toolName,
                                spanId: rev.spanId,
                              })
                            }
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn-danger-ghost btn-xs"
                            onClick={() =>
                              void handleDeleteIds(rev.targetKey, rev.annotationIds)
                            }
                            disabled={deletingKey === rev.targetKey}
                          >
                            {deletingKey === rev.targetKey ? "..." : "删除"}
                          </button>
                        </div>
                      </div>

                      {rev.tags.length > 0 && (
                        <div className="drawer-ann-tags">
                          {rev.tags.map((tag) => (
                            <span key={tag} className="drawer-ann-tag">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      {rev.note && <div className="ann-item-value">{rev.note}</div>}

                      <div className="ann-item-meta">
                        <span>{rev.author ?? "GEA User"}</span>
                        <span>{new Date(rev.updatedAt).toLocaleString()}</span>
                      </div>
                    </div>
                  );
                })}

                {otherAnnotations.map((ann) => (
                  <div key={ann.id} className="ann-item">
                    <div className="ann-item-top">
                      <div className="ann-item-badges">
                        {ann.kind === "correction" && (
                          <span className="ann-badge badge-correction">correction</span>
                        )}
                        {ann.key && <code className="ann-badge badge-key">{ann.key}</code>}
                        {ann.span_id ? (
                          <button
                            type="button"
                            className="ann-target-chip clickable"
                            onClick={() => {
                              setSelectedSpanId(ann.span_id);
                              setActiveTab("spans");
                            }}
                          >
                            span {ann.span_id.slice(0, 8)}
                          </button>
                        ) : (
                          <span className="ann-badge badge-whole">trace</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn-danger-ghost btn-xs"
                        onClick={() => void handleDeleteIds(ann.id, [ann.id])}
                        disabled={deletingKey === ann.id}
                      >
                        {deletingKey === ann.id ? "..." : "删除"}
                      </button>
                    </div>
                    <div className="ann-item-value">{String(ann.value)}</div>
                    <div className="ann-item-meta">
                      <span>{ann.created_by_user_name ?? "GEA User"}</span>
                      <span>{new Date(ann.updated_at).toLocaleString()}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
