import type { PromptVersion } from "../../instructions.ts";
import type { BenchmarkEvolutionPayload } from "../../lib/benchmark-evolution.ts";
import type { EvolutionStoryPayload } from "../../lib/evolution-story.ts";
import {
  parseRunUsagePayload,
  type RunUsageRecord,
} from "../../lib/run-usage.ts";
import {
  parseFullOtlpTrace,
  type GeaTraceFullResponse,
  type ParsedTrace,
} from "../../lib/trace-parser.ts";

export interface AuthUserProfile {
  sub?: string;
  name?: string | null;
  email?: string | null;
  picture?: string | null;
}

export interface AuthSessionInfo {
  configured: boolean;
  authenticated: boolean;
  user: AuthUserProfile | null;
  workspace: string | null;
  workspaceName: string | null;
  workspaceBound: boolean;
  scopes: string[];
  geaBaseUrl: string;
  agentsApiUrl: string;
  isLocalBackend: boolean;
  appUrl: string;
  redirectUri: string;
  agentSlug: string;
  defaultAgentId: string | null;
  agentEnvironment: string;
  projectId: string | null;
}

export interface GeaAgentItem {
  id: string;
  name?: string;
  title?: string;
  slug?: string;
  key?: string;
  description?: string | null;
  environment?: string;
}

export interface ConfiguredAgentResolution {
  found: boolean;
  matchedBy?: string;
  agent?: GeaAgentItem;
  endpoint?: string;
  environment?: string;
  expectedSlug?: string | null;
  expectedId?: string | null;
  isLocalBackend?: boolean;
  availableAgents?: Array<{
    id: string;
    name: string;
    slug?: string;
    environment?: string;
  }>;
  error?: { code?: string; message?: string };
}

export interface GeaSessionItem {
  id: string;
  agent_id: string;
  environment?: string;
  title?: string | null;
  created_at?: string;
  updated_at?: string;
  active_run?: { id: string; status: string } | null;
}

export interface GeaStoredMessagePart {
  type: string;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  args?: unknown;
  output?: unknown;
  result?: unknown;
  errorText?: string;
  id?: string;
  data?: Record<string, unknown>;
}

export interface GeaStoredMessage {
  id: string;
  run_id?: string | null;
  role: "user" | "assistant" | "system" | string;
  parts?: GeaStoredMessagePart[];
  content?: string;
  created_at?: string;
}

export interface GeaTraceListItem {
  traceId: string;
  runId?: string | null;
  agentId?: string | null;
  sourceProjectId?: string | null;
  environment?: string | null;
  origin?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  executions?: Array<{
    runId?: string;
    status?: string | null;
    spanId?: string | null;
    source?: string;
  }>;
}

export interface GeaAnnotationItem {
  id: string;
  trace_id: string;
  span_id: string | null;
  artifact_id: string | null;
  key: string | null;
  schema_id: string | null;
  kind: "correction" | null;
  value: boolean | number | string;
  created_by_user_id: string | null;
  created_by_user_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface GeaAnnotationSchema {
  id: string;
  project_id: string;
  key: string;
  title: string;
  description: string | null;
  type: "boolean" | "categorical" | "numeric" | "text";
  config: Record<string, unknown>;
  archived_at: string | null;
}

export interface GeaAnnotationContext {
  mode: "all" | "selected" | "invalid" | "conflict";
  keys: string[];
  schema_ids: string[];
  editable_schemas: GeaAnnotationSchema[];
  historical_schemas: GeaAnnotationSchema[];
  reason: string | null;
}

export interface GeaRunDetail {
  id: string;
  session_id: string;
  status: string;
  usage?: {
    totalUsage?: {
      inputTokens?: number | null;
      outputTokens?: number | null;
      totalTokens?: number | null;
      cacheReadTokens?: number | null;
      cacheWriteTokens?: number | null;
      inputTokenDetails?: {
        noCacheTokens?: number | null;
        cacheReadTokens?: number | null;
        cacheWriteTokens?: number | null;
      } | null;
    } | null;
  } | null;
}

export interface VersionedAgentSlot {
  version: PromptVersion;
  expectedSlug: string;
  found: boolean;
  isFallback: boolean;
  matchedBy: string | null;
  agent: GeaAgentItem | null;
}

export interface VersionedAgentsResolution {
  found: boolean;
  defaultVersion: PromptVersion;
  versions: VersionedAgentSlot[];
  endpoint?: string;
  environment?: string;
  expectedSlug?: string | null;
  expectedId?: string | null;
  isLocalBackend?: boolean;
  availableAgents?: Array<{
    id: string;
    name: string;
    slug?: string;
    environment?: string;
  }>;
  error?: { code?: string; message?: string };
}

export type AnnotationPutBody =
  | {
      span_id?: string;
      kind?: "correction" | null;
      value: string;
    }
  | {
      span_id?: string;
      key: string;
      value: number | boolean | string;
    }
  | {
      span_id?: string;
      schema_id: string;
      value: number | boolean | string;
    };

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: unknown = null;
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === "object" && "error" in parsed
        ? (parsed as { error?: { message?: string; code?: string } }).error
        : undefined;
    const message =
      errObj?.message ??
      (typeof parsed === "string" && parsed ? parsed : `HTTP ${res.status}`);
    throw new ApiError(res.status, message, errObj?.code);
  }
  return parsed as T;
}

export async function getAuthSession(): Promise<AuthSessionInfo> {
  return fetchJson<AuthSessionInfo>("/api/auth/session");
}

export async function logoutSession(): Promise<void> {
  await fetchJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
}

export async function updateSessionWorkspace(
  workspace: string | null,
): Promise<{ ok: boolean; workspace: string | null }> {
  return fetchJson<{ ok: boolean; workspace: string | null }>(
    "/api/auth/workspace",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace }),
    },
  );
}

export function getOAuthLoginUrl(options?: {
  switchWorkspace?: boolean;
  returnTo?: string;
}): string {
  const params = new URLSearchParams();
  if (options?.switchWorkspace) params.set("switch_workspace", "1");
  const target =
    options?.returnTo ??
    (typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}`
      : "/");
  if (target && target !== "/" && target.startsWith("/") && !target.startsWith("//")) {
    params.set("return_to", target);
  }
  const qs = params.toString();
  return qs ? `/api/auth/login?${qs}` : "/api/auth/login";
}

export async function resolveConfiguredAgent(): Promise<ConfiguredAgentResolution> {
  const res = await fetch("/api/agent");
  const text = await res.text();
  let parsed: ConfiguredAgentResolution = { found: false };
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text) as ConfiguredAgentResolution;
    } catch {
      parsed = { found: false, error: { message: text } };
    }
  }
  if (res.status === 401) {
    throw new ApiError(
      401,
      parsed.error?.message ?? "Session expired. Please sign in again.",
      parsed.error?.code,
    );
  }
  return parsed;
}

export async function resolveVersionedAgents(): Promise<VersionedAgentsResolution> {
  const res = await fetch("/api/agents/versions");
  const text = await res.text();
  let parsed: VersionedAgentsResolution = {
    found: false,
    defaultVersion: "v3",
    versions: [],
  };
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text) as VersionedAgentsResolution;
    } catch {
      parsed = {
        found: false,
        defaultVersion: "v3",
        versions: [],
        error: { message: text },
      };
    }
  }
  if (res.status === 401) {
    throw new ApiError(
      401,
      parsed.error?.message ?? "Session expired. Please sign in again.",
      parsed.error?.code,
    );
  }
  return parsed;
}

export async function getEvolutionStory(): Promise<EvolutionStoryPayload | null> {
  try {
    return await fetchJson<EvolutionStoryPayload>("/api/evolution");
  } catch {
    return null;
  }
}

export async function getBenchmarkEvolution(): Promise<BenchmarkEvolutionPayload | null> {
  try {
    return await fetchJson<BenchmarkEvolutionPayload>("/api/benchmarks");
  } catch {
    return null;
  }
}

export async function addTraceToBenchmark(payload: {
  traceId?: string | null;
  runId?: string | null;
  spanId?: string | null;
  agentVersion?: string;
  title?: string;
  input?: string;
  output?: string;
}): Promise<{
  added: boolean;
  alreadyExists?: boolean;
  datasetPath: string;
  entry: { id: string };
}> {
  return fetchJson<{
    added: boolean;
    alreadyExists?: boolean;
    datasetPath: string;
    entry: { id: string };
  }>(
    "/api/benchmark/add",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
}

export async function listAgents(environment?: string): Promise<GeaAgentItem[]> {
  const params = new URLSearchParams();
  if (environment) params.set("environment", environment);
  const qs = params.toString();
  const data = await fetchJson<{ items?: GeaAgentItem[] }>(
    `/api/gea/agents${qs ? `?${qs}` : ""}`,
  );
  return data.items ?? [];
}

export async function listSessions(
  agentId?: string,
  environment?: string,
): Promise<GeaSessionItem[]> {
  const params = new URLSearchParams({ limit: "50" });
  if (agentId) params.set("agent_id", agentId);
  if (environment) params.set("environment", environment);
  const data = await fetchJson<{ items?: GeaSessionItem[] }>(
    `/api/gea/sessions?${params.toString()}`,
  );
  return data.items ?? [];
}

export async function createSession(input: {
  agent_id: string;
  environment?: string;
  title?: string;
}): Promise<GeaSessionItem> {
  const bodyPayload: Record<string, unknown> = {
    agent_id: input.agent_id,
    ...(input.title ? { title: input.title } : {}),
    ...(input.environment ? { environment: input.environment } : {}),
  };
  return fetchJson<GeaSessionItem>("/api/gea/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(bodyPayload),
  });
}

export async function listSessionMessages(
  sessionId: string,
): Promise<GeaStoredMessage[]> {
  const data = await fetchJson<{ items?: GeaStoredMessage[] }>(
    `/api/gea/sessions/${encodeURIComponent(sessionId)}/messages?limit=100`,
  );
  return data.items ?? [];
}

export async function cancelRun(runId: string): Promise<void> {
  await fetchJson(`/api/gea/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}

export async function getRun(runId: string): Promise<GeaRunDetail | null> {
  try {
    return await fetchJson<GeaRunDetail>(
      `/api/gea/runs/${encodeURIComponent(runId)}`,
    );
  } catch {
    return null;
  }
}

export async function getAllRunUsage(): Promise<Record<string, RunUsageRecord>> {
  try {
    const data = await fetchJson<{ items?: Record<string, RunUsageRecord> }>(
      "/api/run-usage",
    );
    return data.items ?? {};
  } catch {
    return {};
  }
}

export async function getRunUsage(runId: string): Promise<RunUsageRecord | null> {
  try {
    const data = await fetchJson<{ found: boolean; usage?: RunUsageRecord }>(
      `/api/run-usage/${encodeURIComponent(runId)}`,
    );
    return data.found && data.usage ? data.usage : null;
  } catch {
    return null;
  }
}

export async function listTraces(filters: {
  agentId?: string;
  runId?: string;
  sessionId?: string;
  limit?: number;
}): Promise<GeaTraceListItem[]> {
  const params = new URLSearchParams();
  if (filters.agentId) params.set("agent_id", filters.agentId);
  if (filters.runId) params.set("run_id", filters.runId);
  if (filters.sessionId) params.set("session_id", filters.sessionId);
  params.set("limit", String(filters.limit ?? 50));
  const data = await fetchJson<{ items?: GeaTraceListItem[] }>(
    `/api/gea/traces?${params.toString()}`,
  );
  return data.items ?? [];
}

export async function listTracesForRunOnce(runId: string): Promise<{
  items: GeaTraceListItem[];
  unsupportedStatus?: number;
}> {
  try {
    const items = await listTraces({ runId, limit: 5 });
    return { items };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
      return { items: [], unsupportedStatus: err.status };
    }
    throw err;
  }
}

export async function resolveTraceForRun(
  runId: string,
  options: { retryDelaysMs?: readonly number[] } = {},
): Promise<{ trace: GeaTraceListItem | null; unsupportedStatus?: number }> {
  const delays = options.retryDelaysMs ?? [1500, 3000, 5000];
  const maxAttempts = 1 + delays.length;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const { items, unsupportedStatus } = await listTracesForRunOnce(runId);
    if (unsupportedStatus) return { trace: null, unsupportedStatus };
    if (items.length > 0) return { trace: items[0]! };
    if (attempt < delays.length) {
      await new Promise((r) => setTimeout(r, delays[attempt]!));
    }
  }
  return { trace: null };
}

export async function getFullTrace(traceId: string): Promise<ParsedTrace> {
  let cursor: string | null = null;
  let merged: GeaTraceFullResponse | null = null;

  for (let page = 0; page < 5; page += 1) {
    const params = new URLSearchParams({ view: "full", limit: "200" });
    if (cursor) params.set("cursor", cursor);
    const chunk = await fetchJson<GeaTraceFullResponse>(
      `/api/gea/traces/${encodeURIComponent(traceId)}?${params.toString()}`,
    );
    if (!merged) {
      merged = {
        trace: chunk.trace,
        data: { resourceSpans: [...(chunk.data?.resourceSpans ?? [])] },
        nextCursor: chunk.nextCursor ?? null,
      };
    } else {
      merged.data?.resourceSpans?.push(...(chunk.data?.resourceSpans ?? []));
      merged.nextCursor = chunk.nextCursor ?? null;
    }
    cursor = chunk.nextCursor ?? null;
    if (!cursor) break;
  }

  return parseFullOtlpTrace(merged ?? { trace: { traceId } });
}

export async function getAnnotationContext(
  traceId: string,
  projectId?: string | null,
): Promise<GeaAnnotationContext | null> {
  try {
    const params = new URLSearchParams();
    if (projectId) params.set("project_id", projectId);
    const qs = params.toString();
    return await fetchJson<GeaAnnotationContext>(
      `/api/gea/traces/${encodeURIComponent(traceId)}/annotation-context${qs ? `?${qs}` : ""}`,
    );
  } catch {
    return null;
  }
}

export async function listTraceAnnotations(
  traceId: string,
): Promise<GeaAnnotationItem[]> {
  const data = await fetchJson<{ items?: GeaAnnotationItem[] }>(
    `/api/gea/traces/${encodeURIComponent(traceId)}/annotations?include_inapplicable=false`,
  );
  return data.items ?? [];
}

export async function upsertTraceAnnotation(
  traceId: string,
  body: AnnotationPutBody,
): Promise<GeaAnnotationItem> {
  return fetchJson<GeaAnnotationItem>(
    `/api/gea/traces/${encodeURIComponent(traceId)}/annotations`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export async function deleteTraceAnnotation(
  traceId: string,
  annotationId: string,
): Promise<void> {
  await fetchJson(
    `/api/gea/traces/${encodeURIComponent(traceId)}/annotations/${encodeURIComponent(annotationId)}`,
    { method: "DELETE" },
  );
}

export function buildGeaTraceDeepLink(
  session: Pick<AuthSessionInfo, "appUrl" | "workspace" | "projectId">,
  traceId: string,
  runId?: string | null,
  sourceProjectId?: string | null,
): string {
  const base = session.appUrl.replace(/\/+$/u, "");
  const projectId = sourceProjectId || session.projectId;
  if (session.workspace && projectId) {
    const params = new URLSearchParams({
      tab: "traces",
      otelTraceId: traceId,
    });
    if (runId) params.set("otelRunId", runId);
    return `${base}/builder/${encodeURIComponent(session.workspace)}/projects/${encodeURIComponent(projectId)}?${params.toString()}`;
  }
  if (session.workspace) {
    return `${base}/builder/${encodeURIComponent(session.workspace)}/projects`;
  }
  return base;
}

export interface StreamRunCallbacks {
  onRunIdentity?: (identity: { sessionId?: string; runId?: string }) => void;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onToolStart?: (tool: { toolCallId: string; toolName: string }) => void;
  onToolInput?: (tool: { toolCallId: string; toolName?: string; input?: unknown; inputDelta?: string }) => void;
  onToolOutput?: (tool: { toolCallId: string; output?: unknown; errorText?: string }) => void;
  onCompaction?: (event: { id?: string; status: string }) => void;
  onRunUsage?: (usage: RunUsageRecord) => void;
  onError?: (message: string) => void;
}

export async function streamSessionRun(
  sessionId: string,
  input: string,
  callbacks: StreamRunCallbacks,
  signal?: AbortSignal,
): Promise<{ runId?: string; sessionId: string }> {
  const idempotencyKey = crypto.randomUUID();
  const res = await fetch(
    `/api/gea/sessions/${encodeURIComponent(sessionId)}/runs`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({ input, stream: true }),
      signal,
    },
  );

  if (!res.ok) {
    const errText = await res.text();
    let message = `Run request failed (HTTP ${res.status})`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      if (errText) message = errText;
    }
    throw new ApiError(res.status, message);
  }

  let resolvedRunId = res.headers.get("x-gea-agent-run-id") ?? undefined;
  let resolvedSessionId =
    res.headers.get("x-gea-agent-session-id") ?? sessionId;
  if (resolvedRunId) {
    callbacks.onRunIdentity?.({
      sessionId: resolvedSessionId,
      runId: resolvedRunId,
    });
  }

  if (!res.body) return { runId: resolvedRunId, sessionId: resolvedSessionId };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const handleEventBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const raw = dataLines.join("\n").trim();
    if (!raw || raw === "[DONE]") return;

    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(chunk.type ?? "");
    switch (type) {
      case "data-run": {
        const d = chunk.data as Record<string, unknown> | undefined;
        if (typeof d?.run_id === "string" && d.run_id) resolvedRunId = d.run_id;
        if (typeof d?.session_id === "string" && d.session_id)
          resolvedSessionId = d.session_id;
        callbacks.onRunIdentity?.({
          sessionId: resolvedSessionId,
          runId: resolvedRunId,
        });
        break;
      }
      case "text-delta": {
        const delta =
          typeof chunk.delta === "string"
            ? chunk.delta
            : typeof chunk.textDelta === "string"
              ? chunk.textDelta
              : "";
        if (delta) callbacks.onTextDelta?.(delta);
        break;
      }
      case "reasoning-delta": {
        const delta =
          typeof chunk.delta === "string"
            ? chunk.delta
            : typeof chunk.textDelta === "string"
              ? chunk.textDelta
              : "";
        if (delta) callbacks.onReasoningDelta?.(delta);
        break;
      }
      case "tool-input-start": {
        const toolCallId = String(chunk.toolCallId ?? chunk.id ?? crypto.randomUUID());
        const toolName = String(chunk.toolName ?? "tool");
        callbacks.onToolStart?.({ toolCallId, toolName });
        break;
      }
      case "tool-input-delta": {
        const toolCallId = String(chunk.toolCallId ?? chunk.id ?? "");
        const inputDelta = String(chunk.inputTextDelta ?? chunk.delta ?? "");
        if (toolCallId && inputDelta) {
          callbacks.onToolInput?.({ toolCallId, inputDelta });
        }
        break;
      }
      case "tool-input-available":
      case "tool-call": {
        const toolCallId = String(chunk.toolCallId ?? chunk.id ?? crypto.randomUUID());
        const toolName = String(chunk.toolName ?? "tool");
        callbacks.onToolInput?.({
          toolCallId,
          toolName,
          input: chunk.input ?? chunk.args,
        });
        break;
      }
      case "tool-output-available":
      case "tool-result": {
        const toolCallId = String(chunk.toolCallId ?? chunk.id ?? "");
        if (toolCallId) {
          callbacks.onToolOutput?.({
            toolCallId,
            output: chunk.output ?? chunk.result,
          });
        }
        break;
      }
      case "tool-output-error": {
        const toolCallId = String(chunk.toolCallId ?? chunk.id ?? "");
        if (toolCallId) {
          callbacks.onToolOutput?.({
            toolCallId,
            errorText: String(chunk.errorText ?? chunk.error ?? "Tool error"),
          });
        }
        break;
      }
      case "data-context-compaction": {
        const d = chunk.data as Record<string, unknown> | undefined;
        callbacks.onCompaction?.({
          id: typeof chunk.id === "string" ? chunk.id : undefined,
          status: typeof d?.status === "string" ? d.status : "started",
        });
        break;
      }
      case "data-run-usage": {
        const usage = parseRunUsagePayload(chunk.data, {
          runId: resolvedRunId,
          sessionId: resolvedSessionId,
        });
        if (usage) {
          resolvedRunId = usage.runId;
          callbacks.onRunUsage?.(usage);
        }
        break;
      }
      case "error": {
        const errMsg =
          typeof chunk.errorText === "string"
            ? chunk.errorText
            : typeof chunk.message === "string"
              ? chunk.message
              : "Stream error";
        callbacks.onError?.(errMsg);
        break;
      }
      default:
        break;
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/u);
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        const sepMatch = buffer.slice(boundary).match(/^\r?\n\r?\n/u);
        buffer = buffer.slice(boundary + (sepMatch?.[0].length ?? 2));
        handleEventBlock(block);
        boundary = buffer.search(/\r?\n\r?\n/u);
      }
    }
  }
  buffer += decoder.decode();
  if (buffer.trim().length > 0) handleEventBlock(buffer);

  return { runId: resolvedRunId, sessionId: resolvedSessionId };
}
