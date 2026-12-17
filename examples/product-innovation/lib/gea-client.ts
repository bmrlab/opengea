import { z } from "zod";
import type { FailureModeTag } from "./schema.ts";

/**
 * Real GEA Public Open API client (/api/v1) verified against:
 * - packages/contract/src/trace-annotation-http-api.ts
 * - packages/contract/src/annotations-api.ts
 * - packages/contract/src/evaluation-http-api.ts
 * - packages/orpc/src/router/trace-annotation-http-api.openapi.ts
 * - packages/orpc/src/router/evaluation-http-api.openapi.ts
 *
 * Authentication: Personal user API key (`Authorization: Bearer <GEA_API_KEY>`).
 * Required scopes:
 * - traces:read         (GET /api/v1/traces, GET /api/v1/traces/{trace_id})
 * - annotations:read    (GET /api/v1/annotations, GET /api/v1/traces/{trace_id}/annotations)
 * - annotations:write   (PUT /api/v1/traces/{trace_id}/annotations, DELETE /api/v1/traces/{trace_id}/annotations/{annotation_id})
 * - projects:read       (POST /api/v1/projects/{project_id}/evaluations/compare)
 */

export const TRACE_ID_REGEX = /^[0-9a-f]{32}$/u;
export const SPAN_ID_REGEX = /^[0-9a-f]{16}$/u;
export const ANNOTATION_KEY_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/u;

export const geaTraceAnnotationSetBodySchema = z
  .union([
    // 1. Builder Project schema-validated score
    z.strictObject({
      span_id: z.string().regex(SPAN_ID_REGEX).optional(),
      artifact_id: z.string().uuid().optional(),
      schema_id: z.string().uuid(),
      key: z.null().optional(),
      kind: z.null().optional(),
      value: z.union([z.number(), z.boolean(), z.string()]),
    }),
    // 2. Ad-hoc lowercase kebab-case keyed score / tag (no Project schema required)
    z.strictObject({
      span_id: z.string().regex(SPAN_ID_REGEX).optional(),
      artifact_id: z.string().uuid().optional(),
      key: z.string().regex(ANNOTATION_KEY_REGEX),
      schema_id: z.null().optional(),
      kind: z.null().optional(),
      value: z.union([
        z.number().finite(),
        z.boolean(),
        z.string().trim().min(1).max(10_000),
      ]),
    }),
    // 3. Free-text comment or correction
    z.strictObject({
      span_id: z.string().regex(SPAN_ID_REGEX).optional(),
      artifact_id: z.string().uuid().optional(),
      key: z.null().optional(),
      schema_id: z.null().optional(),
      kind: z.literal("correction").nullish(),
      value: z.string().trim().min(1).max(10_000),
    }),
  ])
  .refine((payload) => !(payload.span_id && payload.artifact_id), {
    message: "Choose either span_id or artifact_id, never both.",
  });

export type GeaTraceAnnotationSetBody = z.infer<
  typeof geaTraceAnnotationSetBodySchema
>;

export const geaTraceAnnotationResourceSchema = z.object({
  object: z.literal("builder.trace_annotation"),
  id: z.string().uuid(),
  trace_id: z.string(),
  span_id: z.string().nullable(),
  artifact_id: z.string().uuid().nullable(),
  key: z.string().nullable(),
  schema_id: z.string().uuid().nullable(),
  kind: z.literal("correction").nullable(),
  value: z.union([z.boolean(), z.number(), z.string()]),
  created_by_user_id: z.string().uuid().nullable(),
  created_by_user_name: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type GeaTraceAnnotationResource = z.infer<
  typeof geaTraceAnnotationResourceSchema
>;

export const geaAnnotatedTraceSchema = z.object({
  trace_id: z.string().regex(TRACE_ID_REGEX),
  workspace_id: z.string().uuid(),
  agent_id: z.string().uuid().nullable(),
  origin: z.enum(["live", "dev", "eval", "external"]),
  name: z.string().nullable(),
  started_at: z.string(),
  ended_at: z.string(),
  annotated_at: z.string(),
  executions: z.array(
    z.object({
      source: z.enum(["run", "eval"]),
      run_id: z.string(),
      agent_key: z.string(),
      agent_id: z.string().nullable(),
      version_id: z.string().nullable(),
      version_number: z.number().int().nullable(),
      status: z.string().nullable(),
      case_id: z.string().nullable(),
      judge_id: z.string().nullable(),
    }),
  ),
  annotations: z.array(
    z.object({
      id: z.string().uuid(),
      span_id: z.string().nullable(),
      artifact_id: z.string().uuid().nullable(),
      span_name: z.string().nullable(),
      key: z.string().nullable(),
      kind: z.literal("correction").nullable(),
      value: z.union([z.boolean(), z.number(), z.string()]),
      author: z.object({
        id: z.string().uuid().nullable(),
        name: z.string().nullable(),
      }),
      created_at: z.string(),
      updated_at: z.string(),
    }),
  ),
  io: z
    .object({
      run_id: z.string().uuid(),
      input: z.string(),
      output: z.string(),
      truncated: z.boolean(),
    })
    .nullable()
    .optional(),
});

export type GeaAnnotatedTrace = z.infer<typeof geaAnnotatedTraceSchema>;

export const geaTraceListItemSchema = z
  .object({
    traceId: z.string(),
    workspaceId: z.string(),
    origin: z.enum(["live", "dev", "eval", "external"]),
    agentId: z.string().nullable(),
    runId: z.string().nullable(),
    environment: z.enum(["preview", "production"]).nullable().optional(),
    sourceProjectId: z.string().nullable().optional(),
    executions: z
      .array(
        z
          .object({
            id: z.string(),
            source: z.enum(["run", "eval"]),
            runId: z.string(),
            status: z.string().nullable(),
            spanId: z.string().nullable(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

export type GeaTraceListItem = z.infer<typeof geaTraceListItemSchema>;

export type GeaClientConfig = {
  apiBaseUrl: string;
  apiKey: string;
  workspace?: string;
  projectId?: string;
  appUrl?: string;
  fetchImpl?: typeof fetch;
};

export function readGeaConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): GeaClientConfig | null {
  const apiKey = env.GEA_API_KEY?.trim();
  const apiBaseUrl = (
    env.GEA_API_BASE_URL ??
    env.GEA_APP_URL ??
    ""
  )
    .trim()
    .replace(/\/+$/u, "");
  if (!apiKey || !apiBaseUrl) return null;
  return {
    apiBaseUrl,
    apiKey,
    workspace: env.GEA_WORKSPACE_SLUG?.trim() || undefined,
    projectId: env.GEA_PROJECT_ID?.trim() || undefined,
    appUrl: (env.GEA_APP_URL ?? apiBaseUrl).trim().replace(/\/+$/u, ""),
  };
}

/**
 * Builds the real GEA Agent Builder web URL for inspecting a Trace or its Annotations.
 * Verified against packages/web/src/routes/_workspace/builder/$workspaceSlug/-libs/studio-project-search.ts
 */
export function buildGeaTraceUrl(input: {
  appUrl: string;
  workspaceSlug?: string;
  projectId?: string;
  traceId: string;
  tab?: "traces" | "annotations";
}): string {
  const base = input.appUrl.replace(/\/+$/u, "");
  const workspace = input.workspaceSlug || "default";
  if (input.projectId) {
    const tab = input.tab ?? "traces";
    const params = new URLSearchParams({ tab });
    if (tab === "traces") {
      params.set("otelTraceId", input.traceId);
    }
    return `${base}/builder/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(input.projectId)}?${params.toString()}`;
  }
  return `${base}/builder/${encodeURIComponent(workspace)}?otelTraceId=${encodeURIComponent(input.traceId)}`;
}

/**
 * Converts a rich studio annotation (verdict, score, tags, correction text)
 * into valid GEA PUT /api/v1/traces/{trace_id}/annotations request bodies.
 * Note: GEA ad-hoc annotation keys MUST be lowercase kebab-case (^[a-z0-9]+(-[a-z0-9]+)*$).
 */
export function buildGeaAnnotationPayloads(input: {
  spanId?: string;
  targetScope: "trace" | "step" | "concept";
  targetId?: string;
  verdict: "pass" | "fail";
  score?: number;
  failureTags?: FailureModeTag[];
  correction?: string;
}): GeaTraceAnnotationSetBody[] {
  const payloads: GeaTraceAnnotationSetBody[] = [];
  const spanTarget =
    input.spanId && SPAN_ID_REGEX.test(input.spanId)
      ? { span_id: input.spanId }
      : {};
  const scopePrefix =
    input.targetScope === "concept" && input.targetId
      ? `concept-${input.targetId.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`
      : input.targetScope === "step" && input.targetId
        ? `step-${input.targetId.toLowerCase().replace(/[^a-z0-9]+/gu, "-")}`
        : "overall";

  payloads.push(
    geaTraceAnnotationSetBodySchema.parse({
      ...spanTarget,
      key: `${scopePrefix}-pass`,
      value: input.verdict === "pass",
    }),
  );

  if (typeof input.score === "number") {
    payloads.push(
      geaTraceAnnotationSetBodySchema.parse({
        ...spanTarget,
        key: `${scopePrefix}-score`,
        value: input.score,
      }),
    );
  }

  if (input.failureTags && input.failureTags.length > 0) {
    payloads.push(
      geaTraceAnnotationSetBodySchema.parse({
        ...spanTarget,
        key: `${scopePrefix}-failure-modes`,
        value: input.failureTags.join(","),
      }),
    );
  }

  if (input.correction && input.correction.trim().length > 0) {
    payloads.push(
      geaTraceAnnotationSetBodySchema.parse({
        ...spanTarget,
        kind: "correction",
        value: input.correction.trim(),
      }),
    );
  }

  return payloads;
}

export class GeaApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string;

  constructor(
    message: string,
    options: { status: number; code?: string; requestId?: string },
  ) {
    super(message);
    this.name = "GeaApiError";
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
  }
}

export class GeaOpenApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultWorkspace?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: GeaClientConfig) {
    this.baseUrl = config.apiBaseUrl.replace(/\/+$/u, "");
    this.apiKey = config.apiKey;
    this.defaultWorkspace = config.workspace;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private async requestJson<T>(
    method: "GET" | "PUT" | "POST" | "DELETE",
    path: string,
    options: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
    } = {},
  ): Promise<T> {
    const url = new URL(`/api/v1${path}`, `${this.baseUrl}/`);
    const workspace = options.query?.workspace ?? this.defaultWorkspace;
    if (workspace !== undefined) {
      url.searchParams.set("workspace", String(workspace));
    }
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (key === "workspace" || value === undefined) continue;
      url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = {
      authorization: `Bearer ${this.apiKey}`,
      accept: "application/json",
    };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const response = await this.fetchImpl(url.toString(), {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const errObj =
        typeof data === "object" &&
        data !== null &&
        "error" in data &&
        typeof (data as { error?: unknown }).error === "object" &&
        (data as { error?: unknown }).error !== null
          ? (data as {
              error: { code?: string; message?: string; request_id?: string };
            }).error
          : undefined;
      throw new GeaApiError(
        errObj?.message ??
          `GEA API ${method} /api/v1${path} failed (HTTP ${response.status})`,
        {
          status: response.status,
          code: errObj?.code,
          requestId: errObj?.request_id,
        },
      );
    }

    return data as T;
  }

  /** GET /api/v1/traces */
  async listTraces(params?: {
    workspace?: string;
    agentId?: string;
    runId?: string;
    sessionId?: string;
    environment?: "preview" | "production";
    origin?: "live" | "dev" | "eval" | "external";
    status?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ items: GeaTraceListItem[]; next_cursor: string | null }> {
    const raw = await this.requestJson<{
      items: unknown[];
      next_cursor: string | null;
    }>("GET", "/traces", {
      query: {
        workspace: params?.workspace,
        agent_id: params?.agentId,
        run_id: params?.runId,
        session_id: params?.sessionId,
        environment: params?.environment,
        origin: params?.origin,
        status: params?.status,
        limit: params?.limit ?? 20,
        cursor: params?.cursor,
      },
    });
    return {
      items: z.array(geaTraceListItemSchema).parse(raw.items),
      next_cursor: raw.next_cursor ?? null,
    };
  }

  /** GET /api/v1/traces/{trace_id} */
  async getTrace(
    traceId: string,
    params?: {
      workspace?: string;
      spanId?: string;
      view?: "full" | "summary";
      limit?: number;
      cursor?: string;
    },
  ): Promise<{
    trace: Record<string, unknown>;
    data: Record<string, unknown>;
    nextCursor: string | null;
  }> {
    if (!TRACE_ID_REGEX.test(traceId)) {
      throw new Error(`Invalid OTLP trace_id (expected 32 lowercase hex): ${traceId}`);
    }
    return this.requestJson("GET", `/traces/${traceId}`, {
      query: {
        workspace: params?.workspace,
        spanId: params?.spanId,
        view: params?.view ?? "full",
        limit: params?.limit ?? 100,
        cursor: params?.cursor,
      },
    });
  }

  /** GET /api/v1/traces/{trace_id}/annotations */
  async listTraceAnnotations(
    traceId: string,
    params?: { workspace?: string; includeInapplicable?: boolean },
  ): Promise<{ items: GeaTraceAnnotationResource[]; next_cursor: null }> {
    if (!TRACE_ID_REGEX.test(traceId)) {
      throw new Error(`Invalid OTLP trace_id: ${traceId}`);
    }
    const raw = await this.requestJson<{ items: unknown[]; next_cursor: null }>(
      "GET",
      `/traces/${traceId}/annotations`,
      {
        query: {
          workspace: params?.workspace,
          include_inapplicable:
            params?.includeInapplicable !== undefined
              ? String(params.includeInapplicable)
              : undefined,
        },
      },
    );
    return {
      items: z.array(geaTraceAnnotationResourceSchema).parse(raw.items),
      next_cursor: null,
    };
  }

  /** PUT /api/v1/traces/{trace_id}/annotations */
  async setTraceAnnotation(
    traceId: string,
    body: GeaTraceAnnotationSetBody,
    params?: { workspace?: string },
  ): Promise<GeaTraceAnnotationResource> {
    if (!TRACE_ID_REGEX.test(traceId)) {
      throw new Error(`Invalid OTLP trace_id: ${traceId}`);
    }
    const validated = geaTraceAnnotationSetBodySchema.parse(body);
    const raw = await this.requestJson<unknown>(
      "PUT",
      `/traces/${traceId}/annotations`,
      {
        query: { workspace: params?.workspace },
        body: validated,
      },
    );
    return geaTraceAnnotationResourceSchema.parse(raw);
  }

  /** DELETE /api/v1/traces/{trace_id}/annotations/{annotation_id} */
  async deleteTraceAnnotation(
    traceId: string,
    annotationId: string,
    params?: { workspace?: string },
  ): Promise<{ deleted: true }> {
    if (!TRACE_ID_REGEX.test(traceId)) {
      throw new Error(`Invalid OTLP trace_id: ${traceId}`);
    }
    return this.requestJson(
      "DELETE",
      `/traces/${traceId}/annotations/${annotationId}`,
      {
        query: { workspace: params?.workspace },
      },
    );
  }

  /** GET /api/v1/annotations (paginated workspace export) */
  async exportWorkspaceAnnotations(params?: {
    workspace?: string;
    agentId?: string;
    origin?: "live" | "dev" | "eval" | "external";
    key?: string;
    schemaId?: string;
    since?: string;
    includeIo?: boolean;
    limit?: number;
  }): Promise<GeaAnnotatedTrace[]> {
    const items: GeaAnnotatedTrace[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: unknown[]; next_cursor: string | null } =
        await this.requestJson("GET", "/annotations", {
          query: {
            workspace: params?.workspace,
            agent_id: params?.agentId,
            origin: params?.origin,
            key: params?.key,
            schema_id: params?.schemaId,
            since: params?.since,
            include_io: String(params?.includeIo ?? true),
            limit: params?.limit ?? 100,
            cursor: cursor ?? undefined,
          },
        });
      items.push(...z.array(geaAnnotatedTraceSchema).parse(page.items));
      cursor = page.next_cursor;
    } while (cursor);
    return items;
  }

  /** POST /api/v1/projects/{project_id}/evaluations/compare */
  async compareProjectEvaluations(
    projectId: string,
    runIds: string[],
  ): Promise<Record<string, unknown>> {
    return this.requestJson(
      "POST",
      `/projects/${projectId}/evaluations/compare`,
      {
        body: { runIds },
      },
    );
  }
}
