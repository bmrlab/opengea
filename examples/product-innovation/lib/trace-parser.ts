/**
 * OTLP Full Trace Parser for GEA Open API V1 (`GET /api/v1/traces/{trace_id}?view=full`).
 * Extracts span hierarchy, LLM token usage (`gen_ai.usage.*`), tool calls,
 * and Context Compaction spans (`span.name === "context.compaction"` with `gea.context.*`).
 */

export interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  bytesValue?: string;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKeyValue[] };
}

export interface OtlpKeyValue {
  key: string;
  value?: OtlpAnyValue;
}

export interface OtlpSpanEvent {
  timeUnixNano?: string | number;
  name?: string;
  attributes?: OtlpKeyValue[];
}

export interface OtlpSpan {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  kind?: number | string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  attributes?: OtlpKeyValue[];
  events?: OtlpSpanEvent[];
  status?: {
    code?: number | string;
    message?: string;
  };
}

export interface GeaTraceMetadata {
  traceId: string;
  workspaceId?: string;
  origin?: string | null;
  agentId?: string | null;
  runId?: string | null;
  environment?: string | null;
  sourceProjectId?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  status?: string | null;
  name?: string | null;
  executions?: Array<{
    id?: string;
    source?: string;
    runId?: string;
    status?: string | null;
    spanId?: string | null;
  }>;
}

export interface GeaTraceFullResponse {
  trace?: GeaTraceMetadata;
  data?: {
    resourceSpans?: Array<{
      resource?: { attributes?: OtlpKeyValue[] };
      scopeSpans?: Array<{
        scope?: { name?: string; version?: string };
        spans?: OtlpSpan[];
      }>;
    }>;
  };
  nextCursor?: string | null;
}

export type ParsedSpanCategory = "compaction" | "tool" | "llm" | "agent" | "other";

export interface ParsedCompactionInfo {
  trigger: string | null;
  outcome: string | null;
  finishReason: string | null;
  skipReason: string | null;
  tokensEstimate: number | null;
  tokensThreshold: number | null;
  retainedEstimate: number | null;
  retainedBudget: number | null;
  retainedOverBudget: boolean | null;
  usageScale: number | null;
  compactedCount: number | null;
  outputCount: number | null;
  groupsPreserved: number | null;
}

export interface ParsedLlmInfo {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  finishReason: string | null;
}

export interface ParsedToolInfo {
  toolName: string;
  toolCallId: string | null;
  argsPreview: string | null;
  resultPreview: string | null;
}

export interface ParsedSpan {
  spanId: string;
  parentSpanId: string | null;
  traceId: string;
  name: string;
  scopeName: string | null;
  category: ParsedSpanCategory;
  depth: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  relativeStartMs: number;
  statusCode: "ok" | "error" | "unset";
  statusMessage: string | null;
  inputPreview: string | null;
  outputPreview: string | null;
  attributes: Record<string, unknown>;
  events: Array<{
    name: string;
    timeMs: number | null;
    attributes: Record<string, unknown>;
  }>;
  llm?: ParsedLlmInfo;
  tool?: ParsedToolInfo;
  compaction?: ParsedCompactionInfo;
}

export interface ParsedTraceSummary {
  traceId: string;
  runId: string | null;
  sourceProjectId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  totalDurationMs: number;
  spanCount: number;
  llmCallCount: number;
  toolCallCount: number;
  compactionCount: number;
  errorCount: number;
  otelInputTokens: number;
  otelOutputTokens: number;
  otelTotalTokens: number;
  otelHasTokenData: boolean;
  otelCacheReadTokens: number | null;
  otelCacheWriteTokens: number | null;
  models: string[];
  compactionSpans: ParsedSpan[];
}

export interface ParsedTrace {
  meta: GeaTraceMetadata;
  spans: ParsedSpan[];
  summary: ParsedTraceSummary;
  nextCursor: string | null;
}

export function decodeOtlpAnyValue(value: OtlpAnyValue | undefined): unknown {
  if (!value || typeof value !== "object") return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.intValue !== undefined) {
    const parsed = Number(value.intValue);
    return Number.isSafeInteger(parsed) ? parsed : String(value.intValue);
  }
  if (value.bytesValue !== undefined) return value.bytesValue;
  if (value.arrayValue !== undefined) {
    return (value.arrayValue.values ?? []).map((item) => decodeOtlpAnyValue(item));
  }
  if (value.kvlistValue !== undefined) {
    const out: Record<string, unknown> = {};
    for (const entry of value.kvlistValue.values ?? []) {
      out[entry.key] = decodeOtlpAnyValue(entry.value);
    }
    return out;
  }
  return undefined;
}

export function decodeOtlpAttributes(
  list: OtlpKeyValue[] | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item.key !== "string") continue;
    out[item.key] = decodeOtlpAnyValue(item.value);
  }
  return out;
}

function normalizeHexId(raw: string | undefined, expectedLen: 16 | 32): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const hexRegex = expectedLen === 16 ? /^[0-9a-fA-F]{16}$/u : /^[0-9a-fA-F]{32}$/u;
  if (hexRegex.test(trimmed)) return trimmed.toLowerCase();
  // Fallback: base64-encoded bytes (e.g., protobuf JSON)
  try {
    const binary = atob(trimmed);
    let hex = "";
    for (let i = 0; i < binary.length; i += 1) {
      hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
    }
    if (hex.length === expectedLen) return hex.toLowerCase();
  } catch {
    // ignore
  }
  return trimmed.toLowerCase();
}

function nanoToMs(value: string | number | undefined): number {
  if (value === undefined || value === null || value === "") return 0;
  try {
    const big = typeof value === "number" ? BigInt(Math.trunc(value)) : BigInt(value);
    // Preserve microsecond precision as fractional milliseconds (avoid truncating sub-ms spans to 0)
    return Number(big / 1_000n) / 1_000;
  } catch {
    const n = Number(value);
    return Number.isFinite(n) ? n / 1_000_000 : 0;
  }
}

function numAttr(attrs: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const v = attrs[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const parsed = Number(v);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function strAttr(attrs: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const v = attrs[key];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

function boolAttr(attrs: Record<string, unknown>, ...keys: string[]): boolean | null {
  for (const key of keys) {
    const v = attrs[key];
    if (typeof v === "boolean") return v;
    if (v === "true") return true;
    if (v === "false") return false;
  }
  return null;
}

function previewAttr(attrs: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const v = attrs[key];
    if (v === undefined || v === null) continue;
    if (typeof v === "string") return v;
    try {
      return JSON.stringify(v, null, 2);
    } catch {
      return String(v);
    }
  }
  return null;
}

function resolveStatusCode(raw: number | string | undefined): "ok" | "error" | "unset" {
  if (raw === 2 || raw === "STATUS_CODE_ERROR" || raw === "ERROR") return "error";
  if (raw === 1 || raw === "STATUS_CODE_OK" || raw === "OK") return "ok";
  return "unset";
}

function classifySpan(
  name: string,
  attrs: Record<string, unknown>,
  parentSpanId: string | null,
): ParsedSpanCategory {
  if (
    name === "context.compaction" ||
    attrs["gea.context.compaction.outcome"] !== undefined ||
    attrs["gea.context.compaction.trigger"] !== undefined
  ) {
    return "compaction";
  }
  // Internal context pipeline spans (e.g. context.offload, context.prepareStep)
  // carry gen_ai.tool.name for telemetry, but are NOT tool executions.
  if (name.startsWith("context.")) {
    return "other";
  }
  if (
    name.startsWith("tool:") ||
    name.includes("execute_tool") ||
    name === "ai.toolCall" ||
    attrs["gen_ai.tool.name"] !== undefined ||
    attrs["gea.tool.name"] !== undefined ||
    attrs["ai.toolCall.name"] !== undefined
  ) {
    return "tool";
  }
  if (
    attrs["gen_ai.request.model"] !== undefined ||
    attrs["gen_ai.response.model"] !== undefined ||
    attrs["gen_ai.usage.input_tokens"] !== undefined ||
    attrs["gen_ai.usage.output_tokens"] !== undefined ||
    attrs["ai.model.id"] !== undefined ||
    name.startsWith("ai.streamText") ||
    name.startsWith("ai.generateText") ||
    name.startsWith("chat ")
  ) {
    return "llm";
  }
  if (!parentSpanId || name.includes("agent") || name.includes("run")) {
    return "agent";
  }
  return "other";
}

export function parseFullOtlpTrace(response: GeaTraceFullResponse): ParsedTrace {
  const rawEntries: Array<{ span: OtlpSpan; scopeName: string | null }> = [];
  for (const rs of response.data?.resourceSpans ?? []) {
    for (const ss of rs.scopeSpans ?? []) {
      const scopeName = ss.scope?.name ?? null;
      for (const span of ss.spans ?? []) {
        rawEntries.push({ span, scopeName });
      }
    }
  }

  const traceIdFromMeta = response.trace?.traceId
    ? normalizeHexId(response.trace.traceId, 32)
    : "";

  const unsorted: ParsedSpan[] = rawEntries.map(({ span, scopeName }) => {
    const spanId = normalizeHexId(span.spanId, 16);
    const parentRaw = span.parentSpanId
      ? normalizeHexId(span.parentSpanId, 16)
      : "";
    const parentSpanId =
      parentRaw && !/^0+$/u.test(parentRaw) ? parentRaw : null;
    const traceId = normalizeHexId(span.traceId, 32) || traceIdFromMeta;
    const name = span.name ?? "unnamed-span";
    const attrs = decodeOtlpAttributes(span.attributes);
    const startMs = nanoToMs(span.startTimeUnixNano);
    const endMs = nanoToMs(span.endTimeUnixNano);
    const durationMs = endMs >= startMs ? endMs - startMs : 0;
    const category = classifySpan(name, attrs, parentSpanId);

    const parsed: ParsedSpan = {
      spanId,
      parentSpanId,
      traceId,
      name,
      scopeName,
      category,
      depth: 0,
      startMs,
      endMs,
      durationMs,
      relativeStartMs: 0,
      statusCode: resolveStatusCode(span.status?.code),
      statusMessage: span.status?.message ?? null,
      inputPreview: previewAttr(
        attrs,
        "gen_ai.tool.call.arguments",
        "ai.toolCall.args",
        "gea.tool.input",
        "input.value",
        "gen_ai.input.messages",
        "gen_ai.prompt",
        "ai.prompt.messages",
        "ai.prompt",
        "gea.input",
      ),
      outputPreview: previewAttr(
        attrs,
        "gen_ai.tool.call.result",
        "ai.toolCall.result",
        "gea.tool.output",
        "output.value",
        "gen_ai.output.messages",
        "gen_ai.completion",
        "ai.response.text",
        "ai.response.object",
        "gea.output",
      ),
      attributes: attrs,
      events: (span.events ?? []).map((ev) => ({
        name: ev.name ?? "event",
        timeMs: ev.timeUnixNano ? nanoToMs(ev.timeUnixNano) : null,
        attributes: decodeOtlpAttributes(ev.attributes),
      })),
    };

    if (category === "compaction") {
      parsed.compaction = {
        trigger: strAttr(attrs, "gea.context.compaction.trigger"),
        outcome: strAttr(attrs, "gea.context.compaction.outcome"),
        finishReason: strAttr(attrs, "gea.context.compaction.finish_reason"),
        skipReason: strAttr(attrs, "gea.context.compaction.skip_reason"),
        tokensEstimate: numAttr(attrs, "gea.context.tokens.estimate"),
        tokensThreshold: numAttr(attrs, "gea.context.tokens.threshold"),
        retainedEstimate: numAttr(attrs, "gea.context.tokens.retained_estimate"),
        retainedBudget: numAttr(attrs, "gea.context.tokens.retained_budget"),
        retainedOverBudget: boolAttr(attrs, "gea.context.tokens.retained_over_budget"),
        usageScale: numAttr(attrs, "gea.context.tokens.usage_scale"),
        compactedCount: numAttr(attrs, "gea.context.messages.compacted_count"),
        outputCount: numAttr(attrs, "gea.context.messages.output_count"),
        groupsPreserved: numAttr(attrs, "gea.context.groups.preserved"),
      };
    }

    if (category === "llm") {
      parsed.llm = {
        model: strAttr(
          attrs,
          "gen_ai.response.model",
          "gen_ai.request.model",
          "ai.model.id",
        ),
        inputTokens: numAttr(
          attrs,
          "gen_ai.usage.input_tokens",
          "ai.usage.promptTokens",
        ),
        outputTokens: numAttr(
          attrs,
          "gen_ai.usage.output_tokens",
          "ai.usage.completionTokens",
        ),
        cacheReadTokens: numAttr(
          attrs,
          "gen_ai.usage.cache_read.input_tokens",
          "gen_ai.usage.cache_read_input_tokens",
          "gen_ai.usage.cache_read_tokens",
          "ai.usage.cachedInputTokens",
        ),
        cacheWriteTokens: numAttr(
          attrs,
          "gen_ai.usage.cache_creation.input_tokens",
          "gen_ai.usage.cache_creation_input_tokens",
          "gen_ai.usage.cache_write_tokens",
          "gen_ai.usage.cache_write.input_tokens",
        ),
        finishReason: strAttr(
          attrs,
          "gen_ai.response.finish_reasons",
          "ai.response.finishReason",
        ),
      };
    }

    if (category === "tool") {
      parsed.tool = {
        toolName:
          strAttr(attrs, "gen_ai.tool.name", "gea.tool.name", "ai.toolCall.name") ??
          name.replace(/^tool:/u, "").replace(/^execute_tool\s+/u, ""),
        toolCallId: strAttr(attrs, "gen_ai.tool.call.id", "ai.toolCall.id"),
        argsPreview: previewAttr(
          attrs,
          "gen_ai.tool.call.arguments",
          "ai.toolCall.args",
          "gea.tool.input",
        ),
        resultPreview: previewAttr(
          attrs,
          "gen_ai.tool.call.result",
          "ai.toolCall.result",
          "gea.tool.output",
        ),
      };
    }

    return parsed;
  });

  // Build hierarchy and preorder DFS sorted by startMs
  const byId = new Map<string, ParsedSpan>();
  const childrenMap = new Map<string, ParsedSpan[]>();
  for (const s of unsorted) {
    byId.set(s.spanId, s);
    childrenMap.set(s.spanId, []);
  }
  const roots: ParsedSpan[] = [];
  for (const s of unsorted) {
    if (s.parentSpanId && byId.has(s.parentSpanId) && s.parentSpanId !== s.spanId) {
      childrenMap.get(s.parentSpanId)!.push(s);
    } else {
      roots.push(s);
    }
  }
  const byStart = (a: ParsedSpan, b: ParsedSpan) => a.startMs - b.startMs;
  roots.sort(byStart);
  for (const list of childrenMap.values()) list.sort(byStart);

  const ordered: ParsedSpan[] = [];
  const visit = (node: ParsedSpan, depth: number) => {
    node.depth = depth;
    ordered.push(node);
    for (const child of childrenMap.get(node.spanId) ?? []) {
      visit(child, depth + 1);
    }
  };
  for (const root of roots) visit(root, 0);

  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;
  for (const s of ordered) {
    if (s.startMs > 0 && s.startMs < minStart) minStart = s.startMs;
    if (s.endMs > maxEnd) maxEnd = s.endMs;
  }
  if (!Number.isFinite(minStart)) minStart = 0;
  for (const s of ordered) {
    s.relativeStartMs = s.startMs >= minStart ? s.startMs - minStart : 0;
  }

  let otelInputTokens = 0;
  let otelOutputTokens = 0;
  let otelHasTokenData = false;
  let otelCacheRead: number | null = null;
  let otelCacheWrite: number | null = null;
  const models = new Set<string>();
  const compactionSpans: ParsedSpan[] = [];
  let llmCallCount = 0;
  let toolCallCount = 0;
  let errorCount = 0;

  for (const s of ordered) {
    if (s.statusCode === "error") errorCount += 1;
    if (s.category === "compaction") compactionSpans.push(s);
    if (s.category === "tool") toolCallCount += 1;
    if (s.category === "llm" && s.llm) {
      llmCallCount += 1;
      if (s.llm.model) models.add(s.llm.model);
      if (s.llm.inputTokens != null) {
        otelInputTokens += s.llm.inputTokens;
        otelHasTokenData = true;
      }
      if (s.llm.outputTokens != null) {
        otelOutputTokens += s.llm.outputTokens;
        otelHasTokenData = true;
      }
      if (s.llm.cacheReadTokens != null) {
        otelCacheRead = (otelCacheRead ?? 0) + s.llm.cacheReadTokens;
      }
      if (s.llm.cacheWriteTokens != null) {
        otelCacheWrite = (otelCacheWrite ?? 0) + s.llm.cacheWriteTokens;
      }
    }
  }

  const meta: GeaTraceMetadata = {
    traceId: traceIdFromMeta || ordered[0]?.traceId || "",
    ...response.trace,
  };

  let totalDurationMs = maxEnd > minStart ? maxEnd - minStart : 0;
  if (totalDurationMs === 0 && meta.startedAt && meta.endedAt) {
    const sMs = Date.parse(meta.startedAt);
    const eMs = Date.parse(meta.endedAt);
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
      totalDurationMs = eMs - sMs;
    }
  }

  return {
    meta,
    spans: ordered,
    summary: {
      traceId: meta.traceId,
      runId: meta.runId ?? meta.executions?.[0]?.runId ?? null,
      sourceProjectId: meta.sourceProjectId ?? null,
      startedAt: meta.startedAt ?? null,
      endedAt: meta.endedAt ?? null,
      totalDurationMs,
      spanCount: ordered.length,
      llmCallCount,
      toolCallCount,
      compactionCount: compactionSpans.length,
      errorCount,
      otelInputTokens,
      otelOutputTokens,
      otelTotalTokens: otelInputTokens + otelOutputTokens,
      otelHasTokenData,
      otelCacheReadTokens: otelCacheRead,
      otelCacheWriteTokens: otelCacheWrite,
      models: [...models],
      compactionSpans,
    },
    nextCursor: response.nextCursor ?? null,
  };
}
