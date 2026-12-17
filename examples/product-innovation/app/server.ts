import { execFile } from "node:child_process";
import {
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  resolveStrictAppAgent,
  type ResolvableAgent,
} from "../lib/agent-resolver.ts";
import {
  BENCHMARK_JUDGES_CATALOG,
  emptyCell,
  loadDiskBenchmarkVersions,
  type BenchmarkCellResult,
  type BenchmarkEvolutionPayload,
  type BenchmarkMatrixRow,
  type BenchmarkVersionMilestone,
  type LiveAddedBenchmarkEntry,
} from "../lib/benchmark-evolution.ts";
import {
  buildEmptyLiveEvolutionStory,
  type LiveVersionAnnotationPreview,
} from "../lib/evolution-story.ts";
import {
  deriveSessionTitleFromMessages,
  findLocalTracesByRunId,
  findLocalTracesBySessionId,
  isLegacyPseudoToolTrace,
  readLocalOtlpTraceFull,
} from "../lib/local-trace-index.ts";
import type { PromptVersion } from "../instructions.ts";

const execFileAsync = promisify(execFile);
import {
  parseRunUsagePayload,
  type CompactionStreamEvent,
  type RunUsageRecord,
} from "../lib/run-usage.ts";
import {
  groupTraceAnnotations,
  judgmentByLabel,
  judgmentFromScore,
  type RawTraceAnnotation,
} from "../lib/structured-annotation.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const EXAMPLE_DIR = resolve(__dirname, "..");

export const GEA_OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "agents:invoke",
  "traces:read",
  "annotations:read",
  "annotations:write",
] as const;

export const GEA_OAUTH_SCOPE_STRING = GEA_OAUTH_SCOPES.join(" ");

const SESSION_COOKIE_NAME = "gea_studio_session";
const TXN_COOKIE_NAME = "gea_oauth_txn";
const LOGIN_TXN_TTL_MS = 10 * 60 * 1000;
const REFRESH_LEEWAY_MS = 60 * 1000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export interface StudioServerConfig {
  geaBaseUrl: string;
  agentsApiUrl: string;
  appUrl: string;
  oauthClientId: string;
  oauthClientSecret: string;
  oauthRedirectUri: string;
  requireWorkspaceSelection: boolean;
  workspace: string;
  agentSlug: string;
  agentSlugsByVersion: Record<PromptVersion, string>;
  defaultAgentId: string;
  agentEnvironment: string;
  projectId: string;
  distDir: string;
  usageCachePath: string;
  benchmarkCachePath: string;
  enableLocalCliBridge: boolean;
  localTracesRoots?: string[];
}

export interface OAuthUserProfile {
  sub?: string;
  name?: string | null;
  email?: string | null;
  picture?: string | null;
}

interface OAuthEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  revocationEndpoint: string;
}

interface PendingOAuthLogin {
  state: string;
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  createdAt: number;
}

interface BffOAuthSession {
  id: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  scopes: string[];
  user: OAuthUserProfile;
  workspace: string | null;
  workspaceName: string | null;
  workspaceBound: boolean;
  browserOrigin: string | null;
  createdAt: number;
}

export function loadDotEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const raw = readFileSync(filePath, "utf8");
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function resolveStudioConfig(
  overrides: Partial<StudioServerConfig> = {},
  baseDir: string = EXAMPLE_DIR,
): StudioServerConfig {
  const envFile = {
    ...loadDotEnvFile(resolve(baseDir, ".env")),
    ...loadDotEnvFile(resolve(baseDir, ".env.local")),
  };
  const pick = (key: string, fallback = ""): string => {
    const fromProc = process.env[key];
    if (fromProc !== undefined && fromProc !== "") return fromProc.trim();
    const fromFile = envFile[key];
    if (fromFile !== undefined && fromFile !== "") return fromFile.trim();
    return fallback;
  };

  const geaBaseUrl = (
    overrides.geaBaseUrl ??
    pick("GEA_BASE_URL", pick("GEA_API_BASE_URL", "https://musegea.com"))
  ).replace(/\/+$/u, "");
  const agentsApiUrl = (
    overrides.agentsApiUrl ??
    pick("GEA_AGENTS_API_URL", geaBaseUrl)
  ).replace(/\/+$/u, "");
  const appUrl = (
    overrides.appUrl ?? pick("GEA_APP_URL", geaBaseUrl)
  ).replace(/\/+$/u, "");
  const port = pick("PORT", "4321");

  return {
    geaBaseUrl,
    agentsApiUrl,
    appUrl,
    oauthClientId: overrides.oauthClientId ?? pick("GEA_OAUTH_CLIENT_ID", ""),
    oauthClientSecret:
      overrides.oauthClientSecret ?? pick("GEA_OAUTH_CLIENT_SECRET", ""),
    oauthRedirectUri:
      overrides.oauthRedirectUri ??
      pick("GEA_OAUTH_REDIRECT_URI", `http://127.0.0.1:${port}/api/auth/callback`),
    requireWorkspaceSelection: overrides.requireWorkspaceSelection ?? true,
    workspace: overrides.workspace ?? pick("GEA_WORKSPACE", ""),
    agentSlug: overrides.agentSlug ?? pick("GEA_AGENT_SLUG", "product-innovation"),
    agentSlugsByVersion: overrides.agentSlugsByVersion ?? {
      v1: pick("GEA_AGENT_SLUG_V1", "product-innovation-v1"),
      v2: pick("GEA_AGENT_SLUG_V2", "product-innovation-v2"),
      v3: pick("GEA_AGENT_SLUG_V3", "product-innovation-v3"),
    },
    defaultAgentId: overrides.defaultAgentId ?? pick("GEA_AGENT_ID", ""),
    agentEnvironment:
      overrides.agentEnvironment ??
      pick("GEA_AGENT_ENVIRONMENT", pick("GEA_ENVIRONMENT", "production")),
    projectId: overrides.projectId ?? pick("GEA_PROJECT_ID", ""),
    distDir: overrides.distDir ?? resolve(baseDir, "app/dist"),
    usageCachePath:
      overrides.usageCachePath ?? resolve(baseDir, ".cache/run-usage.json"),
    benchmarkCachePath:
      overrides.benchmarkCachePath ??
      resolve(baseDir, ".cache/benchmark-cases.json"),
    enableLocalCliBridge:
      overrides.enableLocalCliBridge ??
      (isDefaultLocalGatewayUrl(agentsApiUrl, geaBaseUrl, pick("GEA_LOCAL_API_PORT", "8788")) &&
        pick("GEA_LOCAL_CLI_BRIDGE", "1") !== "0"),
    localTracesRoots: overrides.localTracesRoots,
  };
}

function isDefaultLocalGatewayUrl(
  agentsApiUrl: string,
  geaBaseUrl: string,
  expectedLocalPort: string,
): boolean {
  if (agentsApiUrl === geaBaseUrl) return false;
  try {
    const parsed = new URL(agentsApiUrl);
    const isLoopback =
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1";
    return isLoopback && parsed.port === expectedLocalPort;
  } catch {
    return false;
  }
}

function isLocalAgentsApiTarget(config: StudioServerConfig): boolean {
  if (config.agentsApiUrl === config.geaBaseUrl) return false;
  try {
    const parsed = new URL(config.agentsApiUrl);
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function isOAuthConfigured(config: StudioServerConfig): boolean {
  return Boolean(
    config.geaBaseUrl && config.oauthClientId && config.oauthClientSecret,
  );
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  const encoded = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString(
    "base64",
  );
  return `Basic ${encoded}`;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function serializeCookie(
  name: string,
  value: string,
  options: { maxAge?: number; path?: string; httpOnly?: boolean; sameSite?: "Lax" | "Strict" } = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? "/"}`);
  if (options.httpOnly !== false) parts.push("HttpOnly");
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  return parts.join("; ");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function pkceChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier, "utf8").digest("base64url");
}

function extractWorkspaceFromPayload(
  payload: Record<string, unknown>,
): { slug: string | null; name: string | null; bound: boolean } {
  if (typeof payload.workspace === "string" && payload.workspace.trim()) {
    return { slug: payload.workspace.trim(), name: null, bound: true };
  }
  if (payload.workspace && typeof payload.workspace === "object") {
    const ws = payload.workspace as Record<string, unknown>;
    const slug =
      typeof ws.slug === "string" && ws.slug.trim() ? ws.slug.trim() : null;
    const name =
      typeof ws.name === "string" && ws.name.trim() ? ws.name.trim() : null;
    if (slug || name || typeof ws.id === "string") {
      return { slug, name, bound: true };
    }
  }
  if (typeof payload.workspace_slug === "string" && payload.workspace_slug.trim()) {
    return { slug: payload.workspace_slug.trim(), name: null, bound: true };
  }
  if (Array.isArray(payload.authorization_details)) {
    for (const detail of payload.authorization_details) {
      if (detail && typeof detail === "object") {
        const d = detail as Record<string, unknown>;
        if (d.type === "gea_workspace") {
          const slug =
            typeof d.workspace === "string" && d.workspace.trim()
              ? d.workspace.trim()
              : typeof d.slug === "string" && d.slug.trim()
                ? d.slug.trim()
                : null;
          const name =
            typeof d.name === "string" && d.name.trim() ? d.name.trim() : null;
          if (slug || name) return { slug, name, bound: true };
        }
      }
    }
  }
  return { slug: null, name: null, bound: false };
}

class RunUsageStore {
  private cache = new Map<string, RunUsageRecord>();
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, RunUsageRecord>;
      if (parsed && typeof parsed === "object") {
        for (const [key, val] of Object.entries(parsed)) {
          if (val && typeof val === "object" && typeof val.runId === "string") {
            this.cache.set(key, val);
          }
        }
      }
    } catch {
      // Cache file does not exist yet
    }
  }

  async get(runId: string): Promise<RunUsageRecord | null> {
    await this.ensureLoaded();
    return this.cache.get(runId) ?? null;
  }

  async getAll(): Promise<Record<string, RunUsageRecord>> {
    await this.ensureLoaded();
    return Object.fromEntries(this.cache.entries());
  }

  async upsert(record: RunUsageRecord): Promise<void> {
    await this.ensureLoaded();
    const existing = this.cache.get(record.runId);
    const merged: RunUsageRecord = existing
      ? {
          ...existing,
          ...record,
          sessionId: record.sessionId ?? existing.sessionId,
          compactionEvents:
            record.compactionEvents.length >= existing.compactionEvents.length
              ? record.compactionEvents
              : existing.compactionEvents,
          modelCalls:
            record.modelCalls.length > 0 ? record.modelCalls : existing.modelCalls,
          promptCache: record.promptCache.hasCacheMetrics
            ? record.promptCache
            : existing.promptCache,
          totalUsage: record.totalUsage ?? existing.totalUsage,
        }
      : record;
    this.cache.set(record.runId, merged);

    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true });
        const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
        const payload = JSON.stringify(
          Object.fromEntries(this.cache.entries()),
          null,
          2,
        );
        await writeFile(tmp, payload, "utf8");
        await rename(tmp, this.filePath);
      })
      .catch(() => {
        // Non-fatal persistence failure; keep in-memory cache intact
      });
    await this.writeChain;
  }
}

function acceptsWorkspaceQuery(geaSubPath: string): boolean {
  if (geaSubPath === "/agents") return true;
  if (geaSubPath === "/sessions") return true;
  if (geaSubPath === "/traces" || geaSubPath.startsWith("/traces/")) return true;
  if (geaSubPath === "/annotations") return true;
  return false;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string | string[]> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendRedirect(
  res: ServerResponse,
  location: string,
  cookies: string[] = [],
): void {
  const headers: Record<string, string | string[]> = {
    location,
    "cache-control": "no-store",
  };
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  res.writeHead(302, headers);
  res.end();
}

async function readRequestBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

function processSseEventBlock(
  block: string,
  state: {
    runId?: string;
    sessionId?: string;
    compactionEvents: CompactionStreamEvent[];
    latestUsage: RunUsageRecord | null;
  },
): void {
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/u)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return;
  const rawData = dataLines.join("\n").trim();
  if (!rawData || rawData === "[DONE]") return;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawData) as Record<string, unknown>;
  } catch {
    return;
  }

  const type = parsed.type;
  if (type === "data-run" && parsed.data && typeof parsed.data === "object") {
    const d = parsed.data as Record<string, unknown>;
    if (typeof d.run_id === "string" && d.run_id) state.runId = d.run_id;
    if (typeof d.session_id === "string" && d.session_id) state.sessionId = d.session_id;
  } else if (type === "data-context-compaction") {
    const d =
      parsed.data && typeof parsed.data === "object"
        ? (parsed.data as Record<string, unknown>)
        : {};
    state.compactionEvents.push({
      id: typeof parsed.id === "string" ? parsed.id : undefined,
      status: typeof d.status === "string" ? d.status : "unknown",
      observedAt: new Date().toISOString(),
    });
  } else if (type === "data-run-usage") {
    const usage = parseRunUsagePayload(parsed.data, {
      runId: state.runId,
      sessionId: state.sessionId,
      compactionEvents: [...state.compactionEvents],
    });
    if (usage) {
      state.runId = usage.runId;
      state.latestUsage = usage;
    }
  }
}

async function serveStaticFile(
  res: ServerResponse,
  distDir: string,
  pathname: string,
): Promise<void> {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const resolved = resolve(distDir, `.${safePath}`);
  if (!resolved.startsWith(resolve(distDir))) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  let target = resolved;
  if (!existsSync(target) || target === resolve(distDir)) {
    target = resolve(distDir, "index.html");
  }
  if (!existsSync(target)) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end(
      "Frontend bundle not built yet. Run `pnpm app:build` (or `pnpm app:dev`) in examples/product-innovation/.",
    );
    return;
  }

  const content = await readFile(target);
  const ext = extname(target);
  res.writeHead(200, {
    "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
    "cache-control": ext === ".html" ? "no-store" : "public, max-age=3600",
  });
  res.end(content);
}

export function createStudioServer(
  overrides: Partial<StudioServerConfig> = {},
  baseDir: string = EXAMPLE_DIR,
): { server: Server; config: StudioServerConfig } {
  const config = resolveStudioConfig(overrides, baseDir);
  const usageStore = new RunUsageStore(config.usageCachePath);

  const pendingLogins = new Map<string, PendingOAuthLogin>();
  const sessions = new Map<string, BffOAuthSession>();
  const refreshInFlight = new Map<string, Promise<BffOAuthSession | null>>();
  const localCliSessionListCache = new Map<
    string,
    { fetchedAt: number; items: Array<Record<string, unknown>> }
  >();
  const localCliMessagesCache = new Map<
    string,
    { fetchedAt: number; items: Array<Record<string, unknown>> }
  >();

  async function runLocalGeaCliJson<T>(args: string[]): Promise<T | null> {
    if (!config.enableLocalCliBridge) return null;
    try {
      const { stdout } = await execFileAsync("gea", args, {
        cwd: baseDir,
        timeout: 10_000,
        maxBuffer: 16 * 1024 * 1024,
      });
      const trimmed = stdout.trim();
      if (!trimmed) return null;
      return JSON.parse(trimmed) as T;
    } catch {
      return null;
    }
  }

  async function listLocalCliSessions(
    agentId?: string | null,
  ): Promise<Array<Record<string, unknown>>> {
    if (!config.enableLocalCliBridge) return [];
    const cacheKey = agentId ?? "*";
    const cached = localCliSessionListCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < 5_000) {
      return cached.items;
    }
    const args = ["session", "list", "--local"];
    if (agentId) args.push("--agent", agentId);
    args.push("--json");
    const raw = await runLocalGeaCliJson<
      Array<Record<string, unknown>> | { items?: Array<Record<string, unknown>> }
    >(args);
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.items)
        ? raw.items
        : [];
    localCliSessionListCache.set(cacheKey, { fetchedAt: Date.now(), items });
    return items;
  }

  async function getLocalCliSessionMessages(
    sessionId: string,
  ): Promise<Array<Record<string, unknown>> | null> {
    if (!config.enableLocalCliBridge) return null;
    const cached = localCliMessagesCache.get(sessionId);
    if (cached && Date.now() - cached.fetchedAt < 30_000) {
      return cached.items;
    }
    const raw = await runLocalGeaCliJson<
      Array<Record<string, unknown>> | { items?: Array<Record<string, unknown>> }
    >(["session", "messages", "--local", sessionId, "--json"]);
    if (!raw) return null;
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.items)
        ? raw.items
        : [];
    if (items.length > 0) {
      localCliMessagesCache.set(sessionId, { fetchedAt: Date.now(), items });
    }
    return items;
  }

  async function enrichAndMergeLocalCliSessions(
    upstreamItems: Array<Record<string, unknown>>,
    agentId?: string | null,
  ): Promise<Array<Record<string, unknown>>> {
    if (!config.enableLocalCliBridge) return upstreamItems;
    const cliItems = await listLocalCliSessions(agentId);
    const byId = new Map<string, Record<string, unknown>>();
    for (const s of upstreamItems) {
      if (typeof s.id === "string") byId.set(s.id, s);
    }

    const candidates: Array<Record<string, unknown>> = [];
    for (const s of cliItems) {
      const id = typeof s.id === "string" ? s.id : "";
      if (!id || byId.has(id)) continue;
      // Include local CLI sessions that have a real OTLP trace on disk and use the
      // current real-tool architecture (skip retired pseudo-tool legacy runs so old
      // JSON-blob / 0ms sessions do not pollute the live demo workspace).
      const traces = await findLocalTracesBySessionId(id, config.localTracesRoots);
      if (traces.length === 0) continue;
      if (traces.every((t) => isLegacyPseudoToolTrace(t) || t.hasRootError || t.hasToolError)) continue;
      // Also exclude incomplete/timed-out runs that produced no final assistant text or had tool-input errors
      const msgs = await getLocalCliSessionMessages(id);
      const hasToolInputErr = (msgs ?? []).some(
        (m) =>
          Array.isArray(m.parts) &&
          m.parts.some(
            (p) =>
              p &&
              typeof p === "object" &&
              ((p as Record<string, unknown>).state === "output-error" ||
                Boolean((p as Record<string, unknown>).errorText)),
          ),
      );
      if (hasToolInputErr) continue;
      const hasAssistantText = (msgs ?? []).some((m) => {
        if (m.role !== "assistant") return false;
        if (typeof m.content === "string" && m.content.trim().length > 0) return true;
        if (Array.isArray(m.parts)) {
          return m.parts.some(
            (p) =>
              p &&
              typeof p === "object" &&
              (p as Record<string, unknown>).type === "text" &&
              typeof (p as Record<string, unknown>).text === "string" &&
              String((p as Record<string, unknown>).text).trim().length > 0,
          );
        }
        return false;
      });
      if (!hasAssistantText) continue;
      candidates.push(s);
    }

    await Promise.all(
      candidates.map(async (s) => {
        const id = String(s.id);
        const existingTitle = typeof s.title === "string" ? s.title.trim() : "";
        let derivedTitle = existingTitle;
        if (!derivedTitle) {
          const msgs = await getLocalCliSessionMessages(id);
          if (msgs) {
            derivedTitle = deriveSessionTitleFromMessages(msgs) ?? "";
          }
        }
        byId.set(id, {
          ...s,
          title: derivedTitle || s.title || null,
        });
      }),
    );

    const merged = [...byId.values()];
    merged.sort((a, b) => {
      const ta = String(a.updated_at ?? a.created_at ?? "");
      const tb = String(b.updated_at ?? b.created_at ?? "");
      return tb.localeCompare(ta);
    });
    return merged;
  }

  let cachedDiscovery: { fetchedAt: number; endpoints: OAuthEndpoints } | null = null;

  function defaultEndpoints(): OAuthEndpoints {
    return {
      authorizationEndpoint: `${config.geaBaseUrl}/api/auth/oauth2/authorize`,
      tokenEndpoint: `${config.geaBaseUrl}/api/auth/oauth2/token`,
      userinfoEndpoint: `${config.geaBaseUrl}/api/auth/oauth2/userinfo`,
      revocationEndpoint: `${config.geaBaseUrl}/api/auth/oauth2/revoke`,
    };
  }

  async function resolveOAuthEndpoints(): Promise<OAuthEndpoints> {
    if (cachedDiscovery && Date.now() - cachedDiscovery.fetchedAt < 5 * 60 * 1000) {
      return cachedDiscovery.endpoints;
    }
    const fallback = defaultEndpoints();
    try {
      const res = await fetch(
        `${config.geaBaseUrl}/.well-known/oauth-authorization-server/api/auth`,
        { headers: { accept: "application/json" } },
      );
      if (res.ok) {
        const meta = (await res.json()) as Record<string, unknown>;
        const endpoints: OAuthEndpoints = {
          authorizationEndpoint:
            typeof meta.authorization_endpoint === "string"
              ? meta.authorization_endpoint
              : fallback.authorizationEndpoint,
          tokenEndpoint:
            typeof meta.token_endpoint === "string"
              ? meta.token_endpoint
              : fallback.tokenEndpoint,
          userinfoEndpoint:
            typeof meta.userinfo_endpoint === "string"
              ? meta.userinfo_endpoint
              : fallback.userinfoEndpoint,
          revocationEndpoint:
            typeof meta.revocation_endpoint === "string"
              ? meta.revocation_endpoint
              : fallback.revocationEndpoint,
        };
        cachedDiscovery = { fetchedAt: Date.now(), endpoints };
        return endpoints;
      }
    } catch {
      // Fall back to canonical GEA OAuth endpoints
    }
    return fallback;
  }

  function pruneExpiredPendingLogins(): void {
    const cutoff = Date.now() - LOGIN_TXN_TTL_MS;
    for (const [key, txn] of pendingLogins.entries()) {
      if (txn.createdAt < cutoff) pendingLogins.delete(key);
    }
  }

  function getSessionFromRequest(req: IncomingMessage): BffOAuthSession | null {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[SESSION_COOKIE_NAME];
    if (!sid) return null;
    return sessions.get(sid) ?? null;
  }

  async function refreshSessionTokens(
    session: BffOAuthSession,
  ): Promise<BffOAuthSession | null> {
    if (!session.refreshToken) return null;
    const existing = refreshInFlight.get(session.id);
    if (existing) return existing;

    const promise = (async (): Promise<BffOAuthSession | null> => {
      try {
        const endpoints = await resolveOAuthEndpoints();
        const form = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: session.refreshToken!,
        });
        const res = await fetch(endpoints.tokenEndpoint, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
            authorization: basicAuthHeader(
              config.oauthClientId,
              config.oauthClientSecret,
            ),
          },
          body: form.toString(),
        });
        if (!res.ok) {
          sessions.delete(session.id);
          return null;
        }
        const tokenPayload = (await res.json()) as Record<string, unknown>;
        if (typeof tokenPayload.access_token !== "string" || !tokenPayload.access_token) {
          sessions.delete(session.id);
          return null;
        }
        const expiresIn =
          typeof tokenPayload.expires_in === "number" &&
          Number.isFinite(tokenPayload.expires_in)
            ? tokenPayload.expires_in
            : 3600;
        const nextScopes =
          typeof tokenPayload.scope === "string" && tokenPayload.scope.trim()
            ? tokenPayload.scope.trim().split(/\s+/u)
            : session.scopes;
        const rotatedRefresh =
          typeof tokenPayload.refresh_token === "string" &&
          tokenPayload.refresh_token.length > 0
            ? tokenPayload.refresh_token
            : session.refreshToken;

        session.accessToken = tokenPayload.access_token;
        session.refreshToken = rotatedRefresh;
        session.expiresAt = Date.now() + expiresIn * 1000;
        session.scopes = nextScopes;
        const tokenWs = extractWorkspaceFromPayload(tokenPayload);
        if (tokenWs.bound) {
          if (tokenWs.slug) session.workspace = tokenWs.slug;
          if (tokenWs.name) session.workspaceName = tokenWs.name;
          session.workspaceBound = true;
        }
        if (typeof tokenPayload.browserOrigin === "string" && tokenPayload.browserOrigin) {
          session.browserOrigin = tokenPayload.browserOrigin.replace(/\/+$/u, "");
        }
        sessions.set(session.id, session);
        return session;
      } catch {
        return null;
      } finally {
        refreshInFlight.delete(session.id);
      }
    })();

    refreshInFlight.set(session.id, promise);
    return promise;
  }

  async function ensureFreshSession(
    session: BffOAuthSession,
  ): Promise<BffOAuthSession | null> {
    if (Date.now() < session.expiresAt - REFRESH_LEEWAY_MS) {
      return session;
    }
    if (!session.refreshToken) {
      sessions.delete(session.id);
      return null;
    }
    return refreshSessionTokens(session);
  }

  async function handleAuthLogin(
    _req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (!isOAuthConfigured(config)) {
      sendRedirect(
        res,
        "/?auth_error=oauth_not_configured",
      );
      return;
    }

    pruneExpiredPendingLogins();
    const endpoints = await resolveOAuthEndpoints();
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = pkceChallengeS256(codeVerifier);

    const rawReturnTo = url.searchParams.get("return_to") ?? "";
    const safeReturnTo =
      rawReturnTo.startsWith("/") && !rawReturnTo.startsWith("//")
        ? rawReturnTo
        : "/";

    pendingLogins.set(state, {
      state,
      nonce,
      codeVerifier,
      returnTo: safeReturnTo,
      createdAt: Date.now(),
    });

    const authorizeUrl = new URL(endpoints.authorizationEndpoint);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", config.oauthClientId);
    authorizeUrl.searchParams.set("redirect_uri", config.oauthRedirectUri);
    authorizeUrl.searchParams.set("scope", GEA_OAUTH_SCOPE_STRING);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("nonce", nonce);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    const askWorkspace =
      config.requireWorkspaceSelection ||
      url.searchParams.get("select_workspace") === "1";
    if (askWorkspace && !config.workspace) {
      authorizeUrl.searchParams.set(
        "authorization_details",
        JSON.stringify([{ type: "gea_workspace", selection: "required" }]),
      );
      if (url.searchParams.get("switch_workspace") === "1") {
        authorizeUrl.searchParams.set("prompt", "consent");
      }
    }

    const txnCookie = serializeCookie(TXN_COOKIE_NAME, state, {
      maxAge: 600,
      httpOnly: true,
      sameSite: "Lax",
    });
    sendRedirect(res, authorizeUrl.toString(), [txnCookie]);
  }

  async function handleAuthCallback(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    const clearTxnCookie = serializeCookie(TXN_COOKIE_NAME, "", {
      maxAge: 0,
      httpOnly: true,
      sameSite: "Lax",
    });

    const oauthError = url.searchParams.get("error");
    if (oauthError) {
      const desc = url.searchParams.get("error_description") ?? "";
      const redirect = new URL("/", "http://local.invalid");
      redirect.searchParams.set("auth_error", oauthError);
      if (desc) redirect.searchParams.set("auth_error_description", desc);
      sendRedirect(res, `${redirect.pathname}${redirect.search}`, [clearTxnCookie]);
      return;
    }

    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    const cookies = parseCookies(req.headers.cookie);
    const cookieState = cookies[TXN_COOKIE_NAME] ?? "";

    const txn = state ? pendingLogins.get(state) : undefined;
    if (state) pendingLogins.delete(state);

    if (
      !code ||
      !state ||
      !txn ||
      !cookieState ||
      !safeEqual(state, cookieState) ||
      Date.now() - txn.createdAt > LOGIN_TXN_TTL_MS
    ) {
      sendRedirect(res, "/?auth_error=invalid_state", [clearTxnCookie]);
      return;
    }

    try {
      const endpoints = await resolveOAuthEndpoints();
      const form = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: config.oauthRedirectUri,
        code_verifier: txn.codeVerifier,
      });

      const tokenRes = await fetch(endpoints.tokenEndpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
          authorization: basicAuthHeader(
            config.oauthClientId,
            config.oauthClientSecret,
          ),
        },
        body: form.toString(),
      });

      const tokenText = await tokenRes.text();
      let tokenPayload: Record<string, unknown> = {};
      try {
        tokenPayload = JSON.parse(tokenText) as Record<string, unknown>;
      } catch {
        // non-JSON error
      }

      if (
        !tokenRes.ok ||
        typeof tokenPayload.access_token !== "string" ||
        !tokenPayload.access_token
      ) {
        const reason =
          typeof tokenPayload.error_description === "string"
            ? tokenPayload.error_description
            : typeof tokenPayload.error === "string"
              ? tokenPayload.error
              : `Token exchange failed (HTTP ${tokenRes.status})`;
        const redirect = new URL("/", "http://local.invalid");
        redirect.searchParams.set("auth_error", "token_exchange_failed");
        redirect.searchParams.set("auth_error_description", reason);
        sendRedirect(res, `${redirect.pathname}${redirect.search}`, [clearTxnCookie]);
        return;
      }

      const accessToken = tokenPayload.access_token;
      const refreshToken =
        typeof tokenPayload.refresh_token === "string" &&
        tokenPayload.refresh_token.length > 0
          ? tokenPayload.refresh_token
          : null;
      const expiresIn =
        typeof tokenPayload.expires_in === "number" &&
        Number.isFinite(tokenPayload.expires_in)
          ? tokenPayload.expires_in
          : 3600;
      const scopes =
        typeof tokenPayload.scope === "string" && tokenPayload.scope.trim()
          ? tokenPayload.scope.trim().split(/\s+/u)
          : [...GEA_OAUTH_SCOPES];

      let user: OAuthUserProfile = {};
      let userinfoWs = { slug: null as string | null, name: null as string | null, bound: false };
      try {
        const userRes = await fetch(endpoints.userinfoEndpoint, {
          headers: {
            authorization: `Bearer ${accessToken}`,
            accept: "application/json",
          },
        });
        if (userRes.ok) {
          const info = (await userRes.json()) as Record<string, unknown>;
          user = {
            sub: typeof info.sub === "string" ? info.sub : undefined,
            name: typeof info.name === "string" ? info.name : null,
            email: typeof info.email === "string" ? info.email : null,
            picture: typeof info.picture === "string" ? info.picture : null,
          };
          userinfoWs = extractWorkspaceFromPayload(info);
        }
      } catch {
        // Non-fatal: continue with empty user profile if userinfo is unreachable
      }

      const tokenWs = extractWorkspaceFromPayload(tokenPayload);
      const boundWs = tokenWs.bound || userinfoWs.bound;
      const resolvedWorkspace =
        tokenWs.slug || userinfoWs.slug || config.workspace || null;
      const resolvedWorkspaceName = tokenWs.name || userinfoWs.name || null;
      const browserOrigin =
        typeof tokenPayload.browserOrigin === "string" && tokenPayload.browserOrigin
          ? tokenPayload.browserOrigin.replace(/\/+$/u, "")
          : null;

      const sessionId = randomBytes(32).toString("base64url");
      sessions.set(sessionId, {
        id: sessionId,
        accessToken,
        refreshToken,
        expiresAt: Date.now() + expiresIn * 1000,
        scopes,
        user,
        workspace: resolvedWorkspace,
        workspaceName: resolvedWorkspaceName,
        workspaceBound: boundWs,
        browserOrigin,
        createdAt: Date.now(),
      });

      const sessionCookie = serializeCookie(SESSION_COOKIE_NAME, sessionId, {
        maxAge: 30 * 24 * 60 * 60,
        httpOnly: true,
        sameSite: "Lax",
      });
      sendRedirect(res, txn.returnTo || "/", [clearTxnCookie, sessionCookie]);
    } catch (error) {
      const redirect = new URL("/", "http://local.invalid");
      redirect.searchParams.set("auth_error", "callback_exception");
      redirect.searchParams.set(
        "auth_error_description",
        error instanceof Error ? error.message : String(error),
      );
      sendRedirect(res, `${redirect.pathname}${redirect.search}`, [clearTxnCookie]);
    }
  }

  async function handleAuthSession(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const configured = isOAuthConfigured(config);
    const existing = getSessionFromRequest(req);
    let active: BffOAuthSession | null = null;
    if (configured && existing) {
      active = await ensureFreshSession(existing);
    }

    const extraHeaders: Record<string, string | string[]> = {};
    if (existing && !active) {
      extraHeaders["set-cookie"] = serializeCookie(SESSION_COOKIE_NAME, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
      });
    }

    const isLocalBackend = isLocalAgentsApiTarget(config);
    sendJson(
      res,
      200,
      {
        configured,
        authenticated: Boolean(active),
        user: active ? active.user : null,
        workspace: active
          ? active.workspace || config.workspace || null
          : config.workspace || null,
        workspaceName: active ? active.workspaceName : null,
        workspaceBound: active ? active.workspaceBound : false,
        scopes: active ? active.scopes : [...GEA_OAUTH_SCOPES],
        geaBaseUrl: config.geaBaseUrl,
        agentsApiUrl: config.agentsApiUrl,
        isLocalBackend,
        appUrl: (active?.browserOrigin) || config.appUrl,
        redirectUri: config.oauthRedirectUri,
        agentSlug: config.agentSlug,
        defaultAgentId: config.defaultAgentId || null,
        agentEnvironment: config.agentEnvironment || "production",
        projectId: config.projectId || null,
      },
      extraHeaders,
    );
  }

  async function handleAuthLogout(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const existing = getSessionFromRequest(req);
    if (existing) {
      sessions.delete(existing.id);
      if (isOAuthConfigured(config)) {
        const endpoints = await resolveOAuthEndpoints();
        const revokeToken = async (token: string, hint: string) => {
          try {
            await fetch(endpoints.revocationEndpoint, {
              method: "POST",
              headers: {
                "content-type": "application/x-www-form-urlencoded",
                authorization: basicAuthHeader(
                  config.oauthClientId,
                  config.oauthClientSecret,
                ),
              },
              body: new URLSearchParams({
                token,
                token_type_hint: hint,
              }).toString(),
            });
          } catch {
            // Best-effort revocation
          }
        };
        if (existing.refreshToken) {
          await revokeToken(existing.refreshToken, "refresh_token");
        }
        await revokeToken(existing.accessToken, "access_token");
      }
    }

    const clearSessionCookie = serializeCookie(SESSION_COOKIE_NAME, "", {
      maxAge: 0,
      httpOnly: true,
      sameSite: "Lax",
    });
    sendJson(res, 200, { ok: true }, { "set-cookie": clearSessionCookie });
  }

  async function handleUpdateWorkspace(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const existing = getSessionFromRequest(req);
    if (!existing) {
      sendJson(res, 401, {
        error: { code: "UNAUTHENTICATED", message: "Sign in with GEA first." },
      });
      return;
    }
    const raw = await readRequestBody(req);
    let parsed: { workspace?: string | null } = {};
    try {
      parsed = raw ? (JSON.parse(raw.toString("utf8")) as { workspace?: string | null }) : {};
    } catch {
      sendJson(res, 400, {
        error: { code: "BAD_REQUEST", message: "Invalid JSON body." },
      });
      return;
    }
    const nextWs =
      typeof parsed.workspace === "string" && parsed.workspace.trim()
        ? parsed.workspace.trim()
        : null;
    existing.workspace = nextWs;
    sessions.set(existing.id, existing);
    sendJson(res, 200, { ok: true, workspace: existing.workspace });
  }

  async function handleResolveConfiguredAgent(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!isOAuthConfigured(config)) {
      sendJson(res, 503, {
        found: false,
        error: {
          code: "OAUTH_NOT_CONFIGURED",
          message:
            "GEA OAuth 2.1 client is not configured. Copy examples/product-innovation/.env.example to .env.",
        },
      });
      return;
    }

    const existingSession = getSessionFromRequest(req);
    if (!existingSession) {
      sendJson(res, 401, {
        found: false,
        error: {
          code: "UNAUTHENTICATED",
          message: "Not signed in. Click Sign in with GEA to continue.",
        },
      });
      return;
    }

    let session = await ensureFreshSession(existingSession);
    if (!session) {
      const clearCookie = serializeCookie(SESSION_COOKIE_NAME, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
      });
      sendJson(
        res,
        401,
        {
          found: false,
          error: {
            code: "SESSION_EXPIRED",
            message: "Your GEA session expired. Please sign in again.",
          },
        },
        { "set-cookie": clearCookie },
      );
      return;
    }

    const isLocalBackend = isLocalAgentsApiTarget(config);
    const buildAgentsUrl = (activeSession: BffOAuthSession): URL => {
      const upstreamUrl = new URL(`${config.agentsApiUrl}/api/v1/agents`);
      if (!isLocalBackend) {
        if (config.agentEnvironment) {
          upstreamUrl.searchParams.set("environment", config.agentEnvironment);
        }
        const ws = activeSession.workspace || config.workspace || null;
        if (ws) upstreamUrl.searchParams.set("workspace", ws);
      }
      return upstreamUrl;
    };

    const fetchAgents = (activeSession: BffOAuthSession) =>
      fetch(buildAgentsUrl(activeSession), {
        headers: {
          authorization: `Bearer ${activeSession.accessToken}`,
          accept: "application/json",
        },
      });

    let upstream: Response;
    try {
      upstream = await fetchAgents(session);
      if (upstream.status === 401 && session.refreshToken) {
        await upstream.arrayBuffer().catch(() => undefined);
        const refreshed = await refreshSessionTokens(session);
        if (refreshed) {
          session = refreshed;
          upstream = await fetchAgents(session);
        }
      }
    } catch (error) {
      sendJson(res, 502, {
        found: false,
        endpoint: config.agentsApiUrl,
        environment: isLocalBackend ? "local" : config.agentEnvironment,
        expectedSlug: config.agentSlug,
        expectedId: config.defaultAgentId || null,
        isLocalBackend,
        availableAgents: [],
        error: {
          code: isLocalBackend ? "AGENTS_API_UNREACHABLE" : "UPSTREAM_UNREACHABLE",
          message: isLocalBackend
            ? `Configured GEA_AGENTS_API_URL (${config.agentsApiUrl}) is not reachable. Start your local agent with \`pnpm dev\` in examples/product-innovation/.`
            : `Failed to reach GEA API at ${config.agentsApiUrl}: ${
                error instanceof Error ? error.message : String(error)
              }`,
        },
      });
      return;
    }

    if (upstream.status === 401) {
      sessions.delete(session.id);
      const clearCookie = serializeCookie(SESSION_COOKIE_NAME, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
      });
      sendJson(
        res,
        401,
        {
          found: false,
          error: {
            code: "SESSION_EXPIRED",
            message: "Your GEA session expired or was revoked. Please sign in again.",
          },
        },
        { "set-cookie": clearCookie },
      );
      return;
    }

    const rawText = await upstream.text();
    let parsed: { items?: ResolvableAgent[]; error?: { code?: string; message?: string } } = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as typeof parsed) : {};
    } catch {
      // non-JSON
    }

    if (!upstream.ok) {
      sendJson(res, upstream.status, {
        found: false,
        endpoint: config.agentsApiUrl,
        environment: isLocalBackend ? "local" : config.agentEnvironment,
        expectedSlug: config.agentSlug,
        expectedId: config.defaultAgentId || null,
        isLocalBackend,
        availableAgents: [],
        error: {
          code: parsed.error?.code ?? "AGENTS_LIST_FAILED",
          message:
            parsed.error?.message ??
            `Failed to list agents from ${config.agentsApiUrl} (HTTP ${upstream.status}).`,
        },
      });
      return;
    }

    const items = Array.isArray(parsed.items) ? parsed.items : [];
    const resolution = resolveStrictAppAgent(items, {
      agentSlug: config.agentSlug,
      defaultAgentId: config.defaultAgentId,
    });

    if (!resolution.ok) {
      sendJson(res, 404, {
        found: false,
        endpoint: config.agentsApiUrl,
        environment: isLocalBackend ? "local" : config.agentEnvironment,
        expectedSlug: resolution.expectedSlug,
        expectedId: resolution.expectedId,
        isLocalBackend,
        availableAgents: resolution.availableAgents,
        error: {
          code: resolution.code,
          message: resolution.message,
        },
      });
      return;
    }

    sendJson(res, 200, {
      found: true,
      matchedBy: resolution.matchedBy,
      agent: resolution.agent,
      endpoint: config.agentsApiUrl,
      environment: isLocalBackend ? "local" : config.agentEnvironment,
      expectedSlug: config.agentSlug,
      expectedId: config.defaultAgentId || null,
      isLocalBackend,
      availableAgents: items.map((a) => ({
        id: a.id,
        name: a.name ?? a.title ?? a.slug ?? a.id,
        slug: a.slug ?? a.key,
        environment: a.environment,
      })),
    });
  }

  async function handleResolveVersionedAgents(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!isOAuthConfigured(config)) {
      sendJson(res, 503, {
        error: { code: "OAUTH_NOT_CONFIGURED", message: "GEA OAuth 2.1 client is not configured." },
      });
      return;
    }

    const existingSession = getSessionFromRequest(req);
    if (!existingSession) {
      sendJson(res, 401, {
        error: { code: "UNAUTHENTICATED", message: "Not signed in. Click Sign in with GEA to continue." },
      });
      return;
    }

    let session = await ensureFreshSession(existingSession);
    if (!session) {
      sendJson(res, 401, {
        error: { code: "SESSION_EXPIRED", message: "Your GEA session expired. Please sign in again." },
      });
      return;
    }

    const isLocalBackend = isLocalAgentsApiTarget(config);
    const buildAgentsUrl = (activeSession: BffOAuthSession): URL => {
      const u = new URL(`${config.agentsApiUrl}/api/v1/agents`);
      if (!isLocalBackend) {
        if (config.agentEnvironment) {
          u.searchParams.set("environment", config.agentEnvironment);
        }
        const activeWorkspace = activeSession.workspaceBound
          ? activeSession.workspace
          : activeSession.workspace || config.workspace || null;
        if (activeWorkspace) {
          u.searchParams.set("workspace", activeWorkspace);
        }
      }
      return u;
    };

    const fetchAgents = (activeSession: BffOAuthSession) =>
      fetch(buildAgentsUrl(activeSession), {
        method: "GET",
        headers: {
          authorization: `Bearer ${activeSession.accessToken}`,
          accept: "application/json",
        },
      });

    let upstream: Response;
    try {
      upstream = await fetchAgents(session);
      if (upstream.status === 401 && session.refreshToken) {
        await upstream.arrayBuffer().catch(() => undefined);
        const refreshed = await refreshSessionTokens(session);
        if (refreshed) {
          session = refreshed;
          upstream = await fetchAgents(session);
        }
      }
    } catch (error) {
      sendJson(res, 502, {
        endpoint: config.agentsApiUrl,
        environment: isLocalBackend ? "local" : config.agentEnvironment,
        isLocalBackend,
        error: {
          code: isLocalBackend ? "AGENTS_API_UNREACHABLE" : "UPSTREAM_UNREACHABLE",
          message: isLocalBackend
            ? `Configured GEA_AGENTS_API_URL (${config.agentsApiUrl}) is not reachable.`
            : `Failed to reach GEA API at ${config.agentsApiUrl}: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
      return;
    }

    if (upstream.status === 401) {
      sessions.delete(session.id);
      sendJson(res, 401, {
        error: { code: "SESSION_EXPIRED", message: "Your GEA session expired or was revoked." },
      });
      return;
    }

    const rawText = await upstream.text();
    let parsed: { items?: ResolvableAgent[]; error?: { code?: string; message?: string } } = {};
    try {
      parsed = rawText ? (JSON.parse(rawText) as typeof parsed) : {};
    } catch {
      // non-JSON
    }
    if (!upstream.ok) {
      sendJson(res, upstream.status, {
        endpoint: config.agentsApiUrl,
        environment: isLocalBackend ? "local" : config.agentEnvironment,
        isLocalBackend,
        error: {
          code: parsed.error?.code ?? "AGENTS_LIST_FAILED",
          message: parsed.error?.message ?? `Failed to list agents (HTTP ${upstream.status}).`,
        },
      });
      return;
    }

    const items = Array.isArray(parsed.items) ? parsed.items : [];
    const primaryRes = resolveStrictAppAgent(items, {
      agentSlug: config.agentSlug,
      defaultAgentId: config.defaultAgentId,
    });
    const fallbackAgent = primaryRes.ok ? primaryRes.agent : null;

    const versionList: PromptVersion[] = ["v1", "v2", "v3"];
    const versions = versionList.map((ver) => {
      const expectedSlug = config.agentSlugsByVersion[ver];
      const exact = resolveStrictAppAgent(items, { agentSlug: expectedSlug });
      if (exact.ok) {
        return {
          version: ver,
          expectedSlug,
          found: true,
          isFallback: false,
          matchedBy: exact.matchedBy,
          agent: exact.agent,
        };
      }
      if (ver === "v3" && fallbackAgent) {
        return {
          version: ver,
          expectedSlug,
          found: true,
          isFallback: true,
          matchedBy: "fallback-primary",
          agent: fallbackAgent,
        };
      }
      return {
        version: ver,
        expectedSlug,
        found: false,
        isFallback: false,
        matchedBy: null,
        agent: null,
      };
    });

    const anyFound = versions.some((v) => v.found);
    const defaultVersion: PromptVersion =
      versions.find((v) => v.version === "v3" && v.found)?.version ??
      versions.find((v) => v.found)?.version ??
      "v3";

    sendJson(res, anyFound ? 200 : 404, {
      found: anyFound,
      defaultVersion,
      versions,
      endpoint: config.agentsApiUrl,
      environment: isLocalBackend ? "local" : config.agentEnvironment,
      expectedSlug: config.agentSlug,
      expectedId: config.defaultAgentId || null,
      isLocalBackend,
      availableAgents: items.map((a) => ({
        id: a.id,
        name: a.name ?? a.title ?? a.slug ?? a.id,
        slug: a.slug ?? a.key,
        environment: a.environment,
      })),
      ...(anyFound
        ? {}
        : {
            error: {
              code: "AGENT_NOT_FOUND",
              message: `None of ${versionList.map((v) => config.agentSlugsByVersion[v]).join(", ")} (or fallback ${config.agentSlug}) were found on ${config.agentsApiUrl}.`,
            },
          }),
    });
  }

  async function fetchGeaApiJson<T>(
    session: BffOAuthSession,
    subPath: string,
    query: Record<string, string | undefined> = {},
    options: { preferCloudForTraces?: boolean } = {},
  ): Promise<{ ok: boolean; status: number; data: T | null }> {
    const isLocal = isLocalAgentsApiTarget(config);
    const isTraceOrAnn =
      subPath.startsWith("/traces") || subPath.startsWith("/annotations");

    const buildUrl = (baseUrl: string, targetIsLocal: boolean): URL => {
      const u = new URL(`${baseUrl}/api/v1${subPath}`);
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === "") continue;
        if (targetIsLocal && (k === "environment" || k === "workspace")) continue;
        u.searchParams.set(k, v);
      }
      if (!targetIsLocal && !u.searchParams.has("workspace")) {
        if (session.workspaceBound) {
          if (subPath === "/agents" && session.workspace) {
            u.searchParams.set("workspace", session.workspace);
          }
        } else {
          const ws = session.workspace || config.workspace || null;
          if (ws && acceptsWorkspaceQuery(subPath)) {
            u.searchParams.set("workspace", ws);
          }
        }
      }
      return u;
    };

    const runFetch = async (baseUrl: string, targetIsLocal: boolean) => {
      const r = await fetch(buildUrl(baseUrl, targetIsLocal), {
        method: "GET",
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          accept: "application/json",
        },
      });
      const text = await r.text();
      let data: T | null = null;
      if (text.trim()) {
        try {
          data = JSON.parse(text) as T;
        } catch {
          data = null;
        }
      }
      return { ok: r.ok, status: r.status, data };
    };

    const primary = await runFetch(config.agentsApiUrl, isLocal);
    if (
      !primary.ok &&
      isLocal &&
      isTraceOrAnn &&
      options.preferCloudForTraces !== false &&
      (primary.status === 404 || primary.status === 501) &&
      config.geaBaseUrl !== config.agentsApiUrl
    ) {
      return runFetch(config.geaBaseUrl, false);
    }
    return primary;
  }

  async function handleGetEvolution(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const story = buildEmptyLiveEvolutionStory(config.agentSlugsByVersion);
    let remoteBenchmarks: {
      source: "gea-open-api";
      projectId: string;
      items: unknown[];
    } | null = null;

    const existingSession = getSessionFromRequest(req);
    if (existingSession) {
      const session = await ensureFreshSession(existingSession).catch(() => null);
      if (session) {
        try {
          const isLocal = isLocalAgentsApiTarget(config);
          const agentsRes = await fetchGeaApiJson<{ items?: ResolvableAgent[] }>(
            session,
            "/agents",
            isLocal ? {} : { environment: config.agentEnvironment },
          );
          const allAgents = Array.isArray(agentsRes.data?.items)
            ? agentsRes.data!.items!
            : [];

          // Fetch cloud traces list once for fast cross-matching by runId/sessionId/agentId
          const allTracesRes = await fetchGeaApiJson<{
            items?: Array<{
              traceId: string;
              runId?: string | null;
              agentId?: string | null;
              startedAt?: string | null;
              endedAt?: string | null;
              executions?: Array<{ runId?: string | null }>;
            }>;
          }>(session, "/traces", { limit: "100" }).catch(() => ({
            ok: false,
            status: 500,
            data: null,
          }));
          const allTraces = Array.isArray(allTracesRes.data?.items)
            ? allTracesRes.data!.items!
            : [];

          await Promise.all(
            story.versions.map(async (verSlot) => {
              const matched = resolveStrictAppAgent(allAgents, {
                agentSlug: verSlot.slug,
              });
              if (!matched.ok) return;
              const agentId = matched.agent.id;
              verSlot.agentId = agentId;

              const sessRes = await fetchGeaApiJson<{
                items?: Array<{ id: string; title?: string | null }>;
              }>(session, "/sessions", {
                agent_id: agentId,
                limit: "50",
                environment: isLocal ? undefined : config.agentEnvironment,
              }).catch(() => ({ ok: false, status: 500, data: null }));
              const rawVerSessions = Array.isArray(sessRes.data?.items)
                ? (sessRes.data!.items! as Array<Record<string, unknown>>)
                : [];
              const mergedVerSessions = isLocal
                ? await enrichAndMergeLocalCliSessions(rawVerSessions, agentId)
                : rawVerSessions;
              const verSessions = mergedVerSessions.map((s) => ({
                id: String(s.id ?? ""),
                title: typeof s.title === "string" ? s.title : null,
              }));
              verSlot.sessionCount = verSessions.length;
              verSlot.latestSessionId = verSessions[0]?.id ?? null;

              // Collect run_ids and traceIds from this version's sessions (both OAuth & local CLI runs)
              const runIdsForVersion = new Set<string>();
              const localTraceById = new Map<
                string,
                {
                  traceId: string;
                  runId?: string | null;
                  agentId?: string | null;
                  startedAt?: string | null;
                  endedAt?: string | null;
                  executions?: Array<{ runId?: string | null }>;
                }
              >();

              await Promise.all(
                verSessions.slice(0, 12).map(async (s) => {
                  const msgRes = await fetchGeaApiJson<{
                    items?: Array<{ run_id?: string | null }>;
                  }>(session, `/sessions/${encodeURIComponent(s.id)}/messages`).catch(
                    () => ({ ok: false, status: 500, data: null }),
                  );
                  let msgItems = msgRes.data?.items ?? [];
                  if (msgItems.length === 0 && config.enableLocalCliBridge) {
                    const cliMsgs = await getLocalCliSessionMessages(s.id);
                    if (cliMsgs) {
                      msgItems = cliMsgs as Array<{ run_id?: string | null }>;
                    }
                  }
                  for (const m of msgItems) {
                    if (m.run_id) runIdsForVersion.add(m.run_id);
                  }
                  if (isLocal && (config.enableLocalCliBridge || config.localTracesRoots)) {
                    const matchedLocal = await findLocalTracesBySessionId(
                      s.id,
                      config.localTracesRoots,
                    );
                    for (const lt of matchedLocal) {
                      localTraceById.set(lt.traceId, {
                        traceId: lt.traceId,
                        runId: lt.runIds[0] ?? null,
                        agentId,
                        startedAt: lt.startedAt,
                        endedAt: lt.endedAt,
                      });
                    }
                  }
                }),
              );

              if (isLocal && (config.enableLocalCliBridge || config.localTracesRoots)) {
                await Promise.all(
                  [...runIdsForVersion].map(async (rid) => {
                    const matchedLocal = await findLocalTracesByRunId(
                      rid,
                      config.localTracesRoots,
                    );
                    for (const lt of matchedLocal) {
                      if (!localTraceById.has(lt.traceId)) {
                        localTraceById.set(lt.traceId, {
                          traceId: lt.traceId,
                          runId: lt.runIds[0] ?? rid,
                          agentId,
                          startedAt: lt.startedAt,
                          endedAt: lt.endedAt,
                        });
                      }
                    }
                  }),
                );
              }

              // Match real OTel traces belonging to this version (either by agentId, run_id, or local-to-cloud traceId index)
              const verTracesById = new Map<
                string,
                {
                  traceId: string;
                  runId?: string | null;
                  agentId?: string | null;
                  startedAt?: string | null;
                  endedAt?: string | null;
                  executions?: Array<{ runId?: string | null }>;
                }
              >();
              for (const t of allTraces) {
                const rid = t.runId ?? t.executions?.[0]?.runId ?? null;
                if (
                  (t.agentId && t.agentId === agentId) ||
                  (rid && runIdsForVersion.has(rid)) ||
                  localTraceById.has(t.traceId)
                ) {
                  verTracesById.set(t.traceId, t);
                }
              }
              for (const [tid, lt] of localTraceById.entries()) {
                if (!verTracesById.has(tid)) {
                  verTracesById.set(tid, lt);
                }
              }
              const verTraces = [...verTracesById.values()].sort((a, b) =>
                String(b.startedAt ?? "").localeCompare(String(a.startedAt ?? "")),
              );
              verSlot.traceCount = verTraces.length;
              verSlot.latestTraceId = verTraces[0]?.traceId ?? null;

              const durations: number[] = [];
              for (const t of verTraces) {
                if (t.startedAt && t.endedAt) {
                  const ms = Date.parse(t.endedAt) - Date.parse(t.startedAt);
                  if (Number.isFinite(ms) && ms > 0) durations.push(ms);
                }
              }
              if (durations.length > 0) {
                verSlot.avgLatencyMs = Math.round(
                  durations.reduce((a, b) => a + b, 0) / durations.length,
                );
              }

              // Fetch real annotations for this version's traces
              const scores: number[] = [];
              const previews: LiveVersionAnnotationPreview[] = [];
              await Promise.all(
                verTraces.slice(0, 12).map(async (t) => {
                  const annRes = await fetchGeaApiJson<{
                    items?: RawTraceAnnotation[];
                  }>(
                    session,
                    `/traces/${encodeURIComponent(t.traceId)}/annotations`,
                  ).catch(() => ({ ok: false, status: 500, data: null }));
                  const items = Array.isArray(annRes.data?.items)
                    ? annRes.data!.items!
                    : [];
                  const { structured } = groupTraceAnnotations(items);
                  for (const rev of structured) {
                    verSlot.annotationCount += 1;
                    scores.push(rev.score);
                    if (rev.label === "pass") verSlot.passCount += 1;
                    else if (rev.label === "needs_improvement") verSlot.warnCount += 1;
                    else verSlot.failCount += 1;

                    previews.push({
                      traceId: t.traceId,
                      target:
                        rev.kind === "tool"
                          ? `工具调用 · ${rev.toolName ?? rev.spanId?.slice(0, 8) ?? "step"}`
                          : "整轮回复",
                      judgment: judgmentByLabel(rev.label).title,
                      label: rev.label,
                      score: rev.score,
                      tags: rev.tags,
                      note: rev.note,
                      updatedAt: rev.updatedAt,
                    });
                  }
                }),
              );

              previews.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
              verSlot.recentAnnotations = previews.slice(0, 5);
              if (scores.length > 0) {
                const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
                verSlot.avgScorePct = Math.round(avg * 100);
              }
            }),
          );

          if (config.projectId) {
            const benchRes = await fetchGeaApiJson<{ items?: unknown[] }>(
              session,
              `/projects/${encodeURIComponent(config.projectId)}/benchmarks`,
            ).catch(() => ({ ok: false, status: 500, data: null }));
            if (benchRes.ok && Array.isArray(benchRes.data?.items)) {
              remoteBenchmarks = {
                source: "gea-open-api",
                projectId: config.projectId,
                items: benchRes.data!.items!,
              };
            }
          }
        } catch {
          // Best-effort live aggregation
        }
      }
    }

    sendJson(res, 200, {
      ...story,
      remoteBenchmarks,
    });
  }

  async function handleGetBenchmarks(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const diskVersions = loadDiskBenchmarkVersions(baseDir);

    const existingSession = getSessionFromRequest(req);
    const activeSession = existingSession
      ? await ensureFreshSession(existingSession).catch(() => null)
      : null;

    const activeWorkspace = activeSession?.workspace || config.workspace || null;
    const activeUserId =
      activeSession?.user?.sub || activeSession?.user?.email || null;

    // Only expose user-added live benchmark cases when authenticated & strictly scoped to active user + workspace
    let liveAddedCases: LiveAddedBenchmarkEntry[] = [];
    if (activeSession && activeUserId && activeWorkspace) {
      try {
        const raw = await readFile(config.benchmarkCachePath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          liveAddedCases = (parsed as LiveAddedBenchmarkEntry[]).filter(
            (entry) =>
              typeof entry.userId === "string" &&
              entry.userId.length > 0 &&
              typeof entry.workspace === "string" &&
              entry.workspace.length > 0 &&
              entry.userId === activeUserId &&
              entry.workspace === activeWorkspace,
          );
        }
      } catch {
        // No added cases yet
      }
    }

    // Fetch real Cloud GEA benchmarks for the bound project (if configured & authenticated)
    const cloudByKey = new Map<
      string,
      { id: string; key?: string; snapshotId?: string | null; title?: string | null }
    >();
    if (activeSession && config.projectId) {
      const benchRes = await fetchGeaApiJson<{
        items?: Array<{
          id?: string;
          key?: string;
          latestSnapshotId?: string | null;
          snapshotId?: string | null;
          title?: string | null;
        }>;
      }>(
        activeSession,
        `/projects/${encodeURIComponent(config.projectId)}/benchmarks`,
      ).catch(() => ({ ok: false, status: 500, data: null }));
      const rawItems = Array.isArray(benchRes.data)
        ? (benchRes.data as Array<Record<string, unknown>>)
        : Array.isArray(benchRes.data?.items)
          ? benchRes.data!.items!
          : [];
      for (const item of rawItems) {
        const rec = item as Record<string, unknown>;
        const key = typeof rec.key === "string" ? rec.key : "";
        const id = typeof rec.id === "string" ? rec.id : "";
        if (key && id) {
          cloudByKey.set(key, {
            id,
            key,
            snapshotId:
              typeof rec.latestSnapshotId === "string"
                ? rec.latestSnapshotId
                : typeof rec.snapshotId === "string"
                  ? rec.snapshotId
                  : null,
            title: typeof rec.title === "string" ? rec.title : null,
          });
        }
      }
    }

    const browserAppUrl = (activeSession?.browserOrigin || config.appUrl).replace(/\/+$/u, "");

    const seenJudges = new Set<string>();
    const seenCases = new Set<string>();
    const milestones: BenchmarkVersionMilestone[] = diskVersions.map((dv) => {
      const newJudges = dv.judgeIds.filter((j) => !seenJudges.has(j));
      const newCases = dv.cases
        .map((c) => c.caseKey)
        .filter((k) => !seenCases.has(k));
      for (const j of dv.judgeIds) seenJudges.add(j);
      for (const c of dv.cases) seenCases.add(c.caseKey);

      const cloud = cloudByKey.get(dv.cloudKey);
      const cloudUrl =
        cloud && config.projectId && activeWorkspace
          ? `${browserAppUrl}/builder/${encodeURIComponent(activeWorkspace)}/projects/${encodeURIComponent(config.projectId)}?tab=benchmark&benchmarkId=${encodeURIComponent(cloud.id)}`
          : null;

      return {
        version: dv.version,
        cloudKey: dv.cloudKey,
        title: dv.title,
        subtitle: dv.subtitle,
        whyEvolved: dv.whyEvolved,
        caseCount: dv.cases.length,
        judgeIds: dv.judgeIds,
        newJudges,
        newCases,
        cloudBenchmarkId: cloud?.id ?? null,
        cloudSnapshotId: cloud?.snapshotId ?? null,
        cloudUrl,
      };
    });

    // Build canonical unique case list from v1 -> v2 -> v3
    const caseMap = new Map<
      string,
      {
        caseKey: string;
        title: string;
        brief: string;
        origin: "initial_v1" | "from_v1_annotation" | "from_v2_annotation";
        originLabel: string;
        introducedIn: PromptVersion;
        matchKeywords: string[];
        judgeIds: string[];
      }
    >();
    for (const dv of diskVersions) {
      for (const c of dv.cases) {
        const existing = caseMap.get(c.caseKey);
        if (!existing) {
          caseMap.set(c.caseKey, {
            caseKey: c.caseKey,
            title: c.title,
            brief: c.brief,
            origin: c.origin,
            originLabel: c.originLabel,
            introducedIn: dv.version,
            matchKeywords: c.matchKeywords,
            judgeIds: [...c.judgeIds],
          });
        } else {
          existing.judgeIds = [...new Set([...existing.judgeIds, ...c.judgeIds])];
          existing.brief = c.brief;
        }
      }
    }

    const matrixRows: BenchmarkMatrixRow[] = [...caseMap.values()].map((c) => ({
      caseKey: c.caseKey,
      title: c.title,
      brief: c.brief,
      origin: c.origin,
      originLabel: c.originLabel,
      introducedIn: c.introducedIn,
      judgeIds: c.judgeIds,
      results: {
        v1: emptyCell("v1"),
        v2: emptyCell("v2"),
        v3: emptyCell("v3"),
      },
    }));

    // Populate 100% REAL Case x Version cells from real GEA sessions, traces & Cloud annotations
    if (activeSession) {
      try {
        const isLocal = isLocalAgentsApiTarget(config);
        const agentsRes = await fetchGeaApiJson<{ items?: ResolvableAgent[] }>(
          activeSession,
          "/agents",
          isLocal ? {} : { environment: config.agentEnvironment },
        );
        const allAgents = Array.isArray(agentsRes.data?.items)
          ? agentsRes.data!.items!
          : [];

        const versionList: PromptVersion[] = ["v1", "v2", "v3"];
        await Promise.all(
          versionList.map(async (ver) => {
            const matched = resolveStrictAppAgent(allAgents, {
              agentSlug: config.agentSlugsByVersion[ver],
            });
            if (!matched.ok) return;
            const agentId = matched.agent.id;

            const sessRes = await fetchGeaApiJson<{
              items?: Array<Record<string, unknown>>;
            }>(activeSession, "/sessions", {
              agent_id: agentId,
              limit: "30",
              environment: isLocal ? undefined : config.agentEnvironment,
            }).catch(() => ({ ok: false, status: 500, data: null }));
            const rawSessions = Array.isArray(sessRes.data?.items)
              ? sessRes.data!.items!
              : [];
            const mergedSessions = isLocal
              ? await enrichAndMergeLocalCliSessions(rawSessions, agentId)
              : rawSessions;

            for (const row of matrixRows) {
              const caseDef = caseMap.get(row.caseKey);
              if (!caseDef) continue;
              const matchedSession = mergedSessions.find((s) => {
                const title = String(s.title ?? "").toLowerCase();
                return caseDef.matchKeywords.some((kw) =>
                  title.includes(kw.toLowerCase()),
                );
              });
              if (!matchedSession) continue;

              const sessionId = String(matchedSession.id);
              let runId: string | null = null;
              let traceId: string | null = null;
              let durationMs: number | null = null;
              let spanCount: number | null = null;
              let toolsUsed: string[] = [];

              if (isLocal && (config.enableLocalCliBridge || config.localTracesRoots)) {
                const localTraces = (
                  await findLocalTracesBySessionId(sessionId, config.localTracesRoots)
                ).filter((t) => !isLegacyPseudoToolTrace(t));
                if (localTraces.length > 0) {
                  const lt = localTraces[0]!;
                  traceId = lt.traceId;
                  runId = lt.runIds[0] ?? null;
                  durationMs = lt.durationMs;
                  spanCount = lt.spanCount;
                  toolsUsed = lt.toolNames;
                }
              }

              if (!runId) {
                const msgRes = await fetchGeaApiJson<{
                  items?: Array<{ run_id?: string | null; role?: string }>;
                }>(activeSession, `/sessions/${encodeURIComponent(sessionId)}/messages`).catch(
                  () => ({ ok: false, status: 500, data: null }),
                );
                let msgs = msgRes.data?.items ?? [];
                if (msgs.length === 0 && config.enableLocalCliBridge) {
                  const cliMsgs = await getLocalCliSessionMessages(sessionId);
                  if (cliMsgs) msgs = cliMsgs as Array<{ run_id?: string | null; role?: string }>;
                }
                const asst = [...msgs].reverse().find((m) => m.role === "assistant" && m.run_id);
                runId = asst?.run_id ?? msgs[0]?.run_id ?? null;
              }

              if (!traceId && runId) {
                const traceListRes = await fetchGeaApiJson<{
                  items?: Array<{
                    traceId: string;
                    startedAt?: string | null;
                    endedAt?: string | null;
                  }>;
                }>(activeSession, "/traces", { run_id: runId, limit: "5" }).catch(() => ({
                  ok: false,
                  status: 500,
                  data: null,
                }));
                const first = traceListRes.data?.items?.[0];
                if (first?.traceId) {
                  traceId = first.traceId;
                  if (first.startedAt && first.endedAt) {
                    const ms = Date.parse(first.endedAt) - Date.parse(first.startedAt);
                    if (Number.isFinite(ms) && ms > 0) durationMs = Math.round(ms);
                  }
                }
              }

              let annotationCount = 0;
              let avgScorePct: number | null = null;
              let verdictLabel: BenchmarkCellResult["verdictLabel"] = null;
              let tags: string[] = [];
              let note: string | null = null;

              if (traceId) {
                const annRes = await fetchGeaApiJson<{
                  items?: RawTraceAnnotation[];
                }>(
                  activeSession,
                  `/traces/${encodeURIComponent(traceId)}/annotations`,
                ).catch(() => ({ ok: false, status: 500, data: null }));
                const items = Array.isArray(annRes.data?.items)
                  ? annRes.data!.items!
                  : [];
                const { structured } = groupTraceAnnotations(items);
                if (structured.length > 0) {
                  annotationCount = structured.length;
                  const avg =
                    structured.reduce((sum, r) => sum + r.score, 0) / structured.length;
                  avgScorePct = Math.round(avg * 100);
                  const wholeTurn =
                    structured.find((r) => r.kind === "message") ?? structured[0]!;
                  verdictLabel = judgmentFromScore(avg).label;
                  tags = [...new Set(structured.flatMap((r) => r.tags))];
                  note = wholeTurn.note || null;
                }
              }

              row.results[ver] = {
                version: ver,
                status: annotationCount > 0 ? "evaluated" : "ran_unannotated",
                sessionId,
                runId,
                traceId,
                durationMs,
                spanCount,
                toolsUsed,
                annotationCount,
                avgScorePct,
                verdictLabel,
                tags,
                note,
              };
            }
          }),
        );
      } catch {
        // Best-effort live matrix aggregation
      }
    }

    const payload: BenchmarkEvolutionPayload = {
      source: "gea-open-api-live",
      projectId: config.projectId || null,
      workspace: activeWorkspace,
      judges: [...BENCHMARK_JUDGES_CATALOG],
      milestones,
      cases: matrixRows,
      liveAddedCases,
    };
    sendJson(res, 200, payload);
  }

  async function handleAddToBenchmark(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const existingSession = getSessionFromRequest(req);
    const activeSession = existingSession
      ? await ensureFreshSession(existingSession).catch(() => null)
      : null;
    if (!activeSession) {
      sendJson(res, 401, {
        error: { code: "UNAUTHENTICATED", message: "Sign in with GEA first." },
      });
      return;
    }

    const raw = await readRequestBody(req);
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw.toString("utf8")) as Record<string, unknown>) : {};
    } catch {
      sendJson(res, 400, { error: { code: "BAD_JSON", message: "Invalid JSON payload." } });
      return;
    }

    const traceId = typeof body.traceId === "string" ? body.traceId.trim() : "";
    const runId = typeof body.runId === "string" ? body.runId.trim() : "";
    if (!traceId && !runId) {
      sendJson(res, 400, {
        error: { code: "MISSING_TRACE", message: "traceId or runId is required." },
      });
      return;
    }

    const activeWorkspace = activeSession.workspace || config.workspace || null;
    const activeUserId =
      activeSession.user?.sub || activeSession.user?.email || null;
    if (!activeUserId || !activeWorkspace) {
      sendJson(res, 400, {
        error: {
          code: "MISSING_SCOPE",
          message: "Signed-in user identity and workspace are required to save benchmark cases.",
        },
      });
      return;
    }

    const spanId =
      typeof body.spanId === "string" && body.spanId.trim()
        ? body.spanId.trim()
        : null;
    const agentVersion =
      typeof body.agentVersion === "string" && body.agentVersion.trim()
        ? body.agentVersion.trim()
        : "v3";

    const entry: LiveAddedBenchmarkEntry = {
      id: `bm_${randomBytes(6).toString("hex")}`,
      traceId: traceId || null,
      runId: runId || null,
      spanId,
      agentVersion,
      title:
        typeof body.title === "string" && body.title.trim()
          ? body.title.trim()
          : `Trace ${(traceId || runId).slice(0, 10)}`,
      input: typeof body.input === "string" ? body.input : "",
      output: typeof body.output === "string" ? body.output : "",
      addedAt: new Date().toISOString(),
      workspace: activeWorkspace,
      userId: activeUserId,
    };

    let matchedExisting: LiveAddedBenchmarkEntry | null = null;
    try {
      await mkdir(dirname(config.benchmarkCachePath), { recursive: true });
      let existing: LiveAddedBenchmarkEntry[] = [];
      try {
        const content = await readFile(config.benchmarkCachePath, "utf8");
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed)) {
          existing = parsed as LiveAddedBenchmarkEntry[];
        }
      } catch {
        // File does not exist yet
      }

      matchedExisting =
        existing.find((item) => {
          if (item.userId !== activeUserId || item.workspace !== activeWorkspace) {
            return false;
          }
          if (item.agentVersion !== agentVersion) return false;
          if ((item.spanId ?? null) !== spanId) return false;
          const sameTrace = Boolean(traceId) && item.traceId === traceId;
          const sameRun = Boolean(runId) && item.runId === runId;
          return sameTrace || sameRun;
        }) ?? null;

      if (!matchedExisting) {
        existing.unshift(entry);
        const tmp = `${config.benchmarkCachePath}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(existing.slice(0, 200), null, 2), "utf8");
        await rename(tmp, config.benchmarkCachePath);
      }
    } catch (error) {
      sendJson(res, 500, {
        error: {
          code: "BENCHMARK_WRITE_FAILED",
          message: error instanceof Error ? error.message : String(error),
        },
      });
      return;
    }

    if (matchedExisting) {
      sendJson(res, 200, {
        added: false,
        alreadyExists: true,
        entry: matchedExisting,
        datasetPath: ".cache/benchmark-cases.json",
      });
      return;
    }

    sendJson(res, 201, {
      added: true,
      alreadyExists: false,
      entry,
      datasetPath: ".cache/benchmark-cases.json",
    });
  }

  async function handleGeaProxy(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (!isOAuthConfigured(config)) {
      sendJson(res, 503, {
        error: {
          code: "OAUTH_NOT_CONFIGURED",
          message:
            "GEA OAuth 2.1 client is not configured. Copy examples/product-innovation/.env.example to .env and set GEA_BASE_URL, GEA_OAUTH_CLIENT_ID, and GEA_OAUTH_CLIENT_SECRET.",
        },
      });
      return;
    }

    const existingSession = getSessionFromRequest(req);
    if (!existingSession) {
      sendJson(res, 401, {
        error: {
          code: "UNAUTHENTICATED",
          message: "Not signed in. Click Sign in with GEA to continue.",
        },
      });
      return;
    }

    let session = await ensureFreshSession(existingSession);
    if (!session) {
      const clearCookie = serializeCookie(SESSION_COOKIE_NAME, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
      });
      sendJson(
        res,
        401,
        {
          error: {
            code: "SESSION_EXPIRED",
            message: "Your GEA session expired. Please sign in again.",
          },
        },
        { "set-cookie": clearCookie },
      );
      return;
    }

    const subPath = url.pathname.slice("/api/gea".length) || "/";
    const isLocalBackend = isLocalAgentsApiTarget(config);
    const isTraceOrAnnotationPath =
      subPath.startsWith("/traces") || subPath.startsWith("/annotations");

    const buildUpstreamUrl = (
      activeSession: BffOAuthSession,
      baseUrl: string,
      targetIsLocal: boolean,
    ): URL => {
      const upstreamUrl = new URL(`${baseUrl}/api/v1${subPath}`);
      url.searchParams.forEach((value, key) => {
        if (targetIsLocal && (key === "environment" || key === "workspace")) {
          return;
        }
        upstreamUrl.searchParams.append(key, value);
      });
      if (!targetIsLocal && !upstreamUrl.searchParams.has("workspace")) {
        if (activeSession.workspaceBound) {
          // For workspace-bound OAuth tokens, GEA automatically scopes /sessions, /traces,
          // and /annotations to the bound workspace (sending a conflicting ?workspace= returns 403/404).
          // Only pass the exact bound slug on GET /agents to activate the callable Workspace directory.
          if (subPath === "/agents" && activeSession.workspace) {
            upstreamUrl.searchParams.set("workspace", activeSession.workspace);
          }
        } else {
          const activeWorkspace = activeSession.workspace || config.workspace || null;
          if (activeWorkspace && acceptsWorkspaceQuery(subPath)) {
            upstreamUrl.searchParams.set("workspace", activeWorkspace);
          }
        }
      }
      return upstreamUrl;
    };

    const body = await readRequestBody(req);
    const controller = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on("close", onClientClose);

    const doUpstreamFetch = async (
      activeSession: BffOAuthSession,
      baseUrl: string,
      targetIsLocal: boolean,
    ) => {
      const headers = new Headers();
      headers.set("authorization", `Bearer ${activeSession.accessToken}`);
      const forwardHeaders = ["content-type", "accept", "idempotency-key"];
      for (const name of forwardHeaders) {
        const value = req.headers[name];
        if (typeof value === "string" && value.length > 0) {
          headers.set(name, value);
        }
      }
      return fetch(buildUpstreamUrl(activeSession, baseUrl, targetIsLocal), {
        method: req.method ?? "GET",
        headers,
        body: body ? new Uint8Array(body) : undefined,
        signal: controller.signal,
      });
    };

    let upstream: Response;
    let activeBaseUrl = config.agentsApiUrl;
    let activeTargetIsLocal = isLocalBackend;
    try {
      upstream = await doUpstreamFetch(session, activeBaseUrl, activeTargetIsLocal);
      // When local gea agent dev (:8788) does not expose /api/v1/traces or /annotations (404/501),
      // seamlessly fall through to real Cloud GEA Open API V1 with the user's OAuth token!
      if (
        isLocalBackend &&
        isTraceOrAnnotationPath &&
        (upstream.status === 404 || upstream.status === 501) &&
        config.geaBaseUrl !== config.agentsApiUrl
      ) {
        await upstream.arrayBuffer().catch(() => undefined);
        activeBaseUrl = config.geaBaseUrl;
        activeTargetIsLocal = false;
        upstream = await doUpstreamFetch(session, activeBaseUrl, activeTargetIsLocal);
      }
      // On upstream 401, attempt a single refresh-token rotation + retry
      if (upstream.status === 401 && session.refreshToken) {
        await upstream.arrayBuffer().catch(() => undefined);
        const refreshed = await refreshSessionTokens(session);
        if (refreshed) {
          session = refreshed;
          upstream = await doUpstreamFetch(session, activeBaseUrl, activeTargetIsLocal);
        }
      }
    } catch (error) {
      req.off("close", onClientClose);
      if (controller.signal.aborted) return;
      if (isLocalBackend) {
        sendJson(res, 502, {
          error: {
            code: "AGENTS_API_UNREACHABLE",
            message: `Configured GEA_AGENTS_API_URL (${config.agentsApiUrl}) is not reachable. Start your local agent with \`pnpm dev\` in examples/product-innovation/.`,
          },
        });
        return;
      }
      sendJson(res, 502, {
        error: {
          code: "UPSTREAM_UNREACHABLE",
          message: `Failed to reach GEA API at ${config.agentsApiUrl}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        },
      });
      return;
    }

    if (upstream.status === 401) {
      await upstream.arrayBuffer().catch(() => undefined);
      req.off("close", onClientClose);
      sessions.delete(session.id);
      const clearCookie = serializeCookie(SESSION_COOKIE_NAME, "", {
        maxAge: 0,
        httpOnly: true,
        sameSite: "Lax",
      });
      sendJson(
        res,
        401,
        {
          error: {
            code: "SESSION_EXPIRED",
            message: "Your GEA session expired or was revoked. Please sign in again.",
          },
        },
        { "set-cookie": clearCookie },
      );
      return;
    }

    const responseHeaders: Record<string, string> = {
      "cache-control": "no-store",
    };
    const passThroughHeaders = [
      "content-type",
      "x-gea-agent-session-id",
      "x-gea-agent-run-id",
      "x-vercel-ai-ui-message-stream",
      "x-request-id",
    ];
    for (const name of passThroughHeaders) {
      const val = upstream.headers.get(name);
      if (val !== null) responseHeaders[name] = val;
    }

    const contentType = upstream.headers.get("content-type") ?? "";
    const isSse = contentType.includes("text/event-stream");

    if (!isSse || !upstream.body) {
      const payload = Buffer.from(await upstream.arrayBuffer());
      req.off("close", onClientClose);

      const method = (req.method ?? "GET").toUpperCase();
      const canUseLocalBridge =
        isLocalBackend &&
        (config.enableLocalCliBridge || config.localTracesRoots !== undefined);

      if (canUseLocalBridge && method === "GET") {
        // 1. GET /api/gea/sessions — merge real local CLI-run sessions (with derived titles)
        if (subPath === "/sessions" && upstream.ok && config.enableLocalCliBridge) {
          try {
            const parsed = JSON.parse(payload.toString("utf8")) as {
              items?: Array<Record<string, unknown>>;
              next_cursor?: string | null;
            };
            const merged = await enrichAndMergeLocalCliSessions(
              Array.isArray(parsed.items) ? parsed.items : [],
              url.searchParams.get("agent_id"),
            );
            sendJson(res, 200, {
              ...parsed,
              items: merged,
            });
            return;
          } catch {
            // Fall through to raw upstream response
          }
        }

        // 2. GET /api/gea/sessions/{id}/messages — fall back to documented `gea session messages --local` on 404
        const sessMsgMatch = /^\/sessions\/([^/]+)\/messages$/u.exec(subPath);
        if (
          sessMsgMatch?.[1] &&
          upstream.status === 404 &&
          config.enableLocalCliBridge
        ) {
          const sid = decodeURIComponent(sessMsgMatch[1]);
          const cliMsgs = await getLocalCliSessionMessages(sid);
          if (cliMsgs && cliMsgs.length > 0) {
            sendJson(res, 200, { items: cliMsgs, next_cursor: null });
            return;
          }
        }

        // 3. GET /api/gea/traces?run_id=...&session_id=... — map local run_id/session_id to real OTLP traceId
        if (subPath === "/traces") {
          const runIdParam = url.searchParams.get("run_id")?.trim() ?? "";
          const sessionIdParam = url.searchParams.get("session_id")?.trim() ?? "";
          let upstreamItems: unknown[] = [];
          if (upstream.ok) {
            try {
              const parsed = JSON.parse(payload.toString("utf8")) as {
                items?: unknown[];
              };
              if (Array.isArray(parsed.items)) upstreamItems = parsed.items;
            } catch {
              // ignore
            }
          }
          if (
            upstreamItems.length === 0 &&
            (runIdParam || sessionIdParam)
          ) {
            const matchedById = new Map<string, {
              traceId: string;
              runId: string | null;
              sourceProjectId: string | null;
              startedAt: string | null;
              endedAt: string | null;
              origin: string;
            }>();

            if (runIdParam) {
              const hits = await findLocalTracesByRunId(
                runIdParam,
                config.localTracesRoots,
              );
              for (const h of hits) {
                matchedById.set(h.traceId, {
                  traceId: h.traceId,
                  runId: h.runIds[0] ?? runIdParam,
                  sourceProjectId: config.projectId || null,
                  startedAt: h.startedAt,
                  endedAt: h.endedAt,
                  origin: "external",
                });
              }
            }

            if (sessionIdParam) {
              const directHits = await findLocalTracesBySessionId(
                sessionIdParam,
                config.localTracesRoots,
              );
              for (const h of directHits) {
                if (!matchedById.has(h.traceId)) {
                  matchedById.set(h.traceId, {
                    traceId: h.traceId,
                    runId: h.runIds[0] ?? null,
                    sourceProjectId: config.projectId || null,
                    startedAt: h.startedAt,
                    endedAt: h.endedAt,
                    origin: "external",
                  });
                }
              }
              if (matchedById.size === 0 && config.enableLocalCliBridge) {
                const msgs = await getLocalCliSessionMessages(sessionIdParam);
                for (const m of msgs ?? []) {
                  const rid = typeof m.run_id === "string" ? m.run_id : "";
                  if (!rid) continue;
                  const hits = await findLocalTracesByRunId(
                    rid,
                    config.localTracesRoots,
                  );
                  for (const h of hits) {
                    if (!matchedById.has(h.traceId)) {
                      matchedById.set(h.traceId, {
                        traceId: h.traceId,
                        runId: rid,
                        sourceProjectId: config.projectId || null,
                        startedAt: h.startedAt,
                        endedAt: h.endedAt,
                        origin: "external",
                      });
                    }
                  }
                }
              }
            }

            if (matchedById.size > 0) {
              sendJson(res, 200, {
                items: [...matchedById.values()],
                next_cursor: null,
              });
              return;
            }
          }
        }

        // 4. GET /api/gea/traces/{traceId} — if not yet pushed to Cloud GEA (404), serve real local OTLP spans
        const traceDetailMatch = /^\/traces\/([0-9a-fA-F]{32})$/u.exec(subPath);
        if (traceDetailMatch?.[1] && upstream.status === 404) {
          const localFull = await readLocalOtlpTraceFull(
            traceDetailMatch[1],
            config.localTracesRoots,
          );
          if (localFull) {
            if (localFull.trace && config.projectId && !localFull.trace.sourceProjectId) {
              localFull.trace.sourceProjectId = config.projectId;
            }
            sendJson(res, 200, localFull);
            return;
          }
        }
      }

      res.writeHead(upstream.status, responseHeaders);
      res.end(payload);
      return;
    }

    // Live SSE tee: forward chunks immediately while capturing runId, compaction events, and data-run-usage
    responseHeaders["connection"] = "keep-alive";
    responseHeaders["x-accel-buffering"] = "no";
    res.writeHead(upstream.status, responseHeaders);

    const sseState: {
      runId?: string;
      sessionId?: string;
      compactionEvents: CompactionStreamEvent[];
      latestUsage: RunUsageRecord | null;
    } = {
      runId: upstream.headers.get("x-gea-agent-run-id") ?? undefined,
      sessionId: upstream.headers.get("x-gea-agent-session-id") ?? undefined,
      compactionEvents: [],
      latestUsage: null,
    };

    const decoder = new TextDecoder();
    let sseBuffer = "";

    const reader = upstream.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          if (!res.writableEnded) {
            res.write(value);
          }
          sseBuffer += decoder.decode(value, { stream: true });
          let boundary = sseBuffer.search(/\r?\n\r?\n/u);
          while (boundary >= 0) {
            const block = sseBuffer.slice(0, boundary);
            const sepMatch = sseBuffer.slice(boundary).match(/^\r?\n\r?\n/u);
            sseBuffer = sseBuffer.slice(boundary + (sepMatch?.[0].length ?? 2));
            processSseEventBlock(block, sseState);
            boundary = sseBuffer.search(/\r?\n\r?\n/u);
          }
        }
      }
      sseBuffer += decoder.decode();
      if (sseBuffer.trim().length > 0) {
        processSseEventBlock(sseBuffer, sseState);
      }
    } catch {
      // Client abort or stream close
    } finally {
      req.off("close", onClientClose);

      if (sseState.latestUsage) {
        sseState.latestUsage.compactionEvents = sseState.compactionEvents;
        await usageStore.upsert(sseState.latestUsage);
      } else if (sseState.runId && sseState.compactionEvents.length > 0) {
        await usageStore.upsert({
          runId: sseState.runId,
          sessionId: sseState.sessionId,
          capturedAt: new Date().toISOString(),
          usageComplete: false,
          totalUsage: null,
          promptCache: {
            hasCacheMetrics: false,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            noCacheTokens: 0,
            cacheWriteByTtl: { "5m": 0, "1h": 0 },
            cacheHitRate: null,
            textTokens: 0,
            reasoningTokens: 0,
          },
          modelCalls: [],
          compactionEvents: sseState.compactionEvents,
        });
      }

      if (!res.writableEnded) res.end();
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? "127.0.0.1";
      const url = new URL(req.url ?? "/", `http://${host}`);

      if (url.pathname === "/api/health" && req.method === "GET") {
        sendJson(res, 200, {
          ok: true,
          configured: isOAuthConfigured(config),
        });
        return;
      }

      if (url.pathname === "/api/auth/login" && req.method === "GET") {
        await handleAuthLogin(req, res, url);
        return;
      }

      if (url.pathname === "/api/auth/callback" && req.method === "GET") {
        await handleAuthCallback(req, res, url);
        return;
      }

      if (url.pathname === "/api/auth/session" && req.method === "GET") {
        await handleAuthSession(req, res);
        return;
      }

      if (url.pathname === "/api/auth/logout" && req.method === "POST") {
        await handleAuthLogout(req, res);
        return;
      }

      if (url.pathname === "/api/auth/workspace" && req.method === "POST") {
        await handleUpdateWorkspace(req, res);
        return;
      }

      if (url.pathname === "/api/agent" && req.method === "GET") {
        await handleResolveConfiguredAgent(req, res);
        return;
      }

      if (url.pathname === "/api/agents/versions" && req.method === "GET") {
        await handleResolveVersionedAgents(req, res);
        return;
      }

      if (url.pathname === "/api/evolution" && req.method === "GET") {
        await handleGetEvolution(req, res);
        return;
      }

      if (url.pathname === "/api/benchmarks" && req.method === "GET") {
        await handleGetBenchmarks(req, res);
        return;
      }

      if (url.pathname === "/api/benchmark/add" && req.method === "POST") {
        await handleAddToBenchmark(req, res);
        return;
      }

      if (url.pathname === "/api/run-usage" && req.method === "GET") {
        if (!getSessionFromRequest(req)) {
          sendJson(res, 401, {
            error: { code: "UNAUTHENTICATED", message: "Sign in with GEA first." },
          });
          return;
        }
        const items = await usageStore.getAll();
        sendJson(res, 200, { items });
        return;
      }

      if (url.pathname.startsWith("/api/run-usage/") && req.method === "GET") {
        if (!getSessionFromRequest(req)) {
          sendJson(res, 401, {
            error: { code: "UNAUTHENTICATED", message: "Sign in with GEA first." },
          });
          return;
        }
        const runId = decodeURIComponent(
          url.pathname.slice("/api/run-usage/".length),
        );
        const usage = await usageStore.get(runId);
        if (!usage) {
          sendJson(res, 404, { found: false, runId });
          return;
        }
        sendJson(res, 200, { found: true, usage });
        return;
      }

      if (url.pathname.startsWith("/api/gea/")) {
        await handleGeaProxy(req, res, url);
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        sendJson(res, 404, {
          error: {
            code: "NOT_FOUND",
            message: `Unknown API route: ${url.pathname}`,
          },
        });
        return;
      }

      await serveStaticFile(res, config.distDir, url.pathname);
    })().catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: {
            code: "INTERNAL_ERROR",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  return { server, config };
}

function parsePortArg(argv: string[]): number {
  const idx = argv.indexOf("--port");
  if (idx >= 0 && argv[idx + 1]) {
    const parsed = Number(argv[idx + 1]);
    if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
  }
  const fromEnv = Number(process.env.PORT);
  if (Number.isInteger(fromEnv) && fromEnv > 0 && fromEnv < 65536) return fromEnv;
  return 4321;
}

const isMain =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const port = parsePortArg(process.argv.slice(2));
  const { server, config } = createStudioServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(
      `\n  Product Innovation Live Chat & Trace Studio (GEA OAuth 2.1 + PKCE)\n  Local URL:     http://127.0.0.1:${port}\n  OAuth Issuer:  ${config.geaBaseUrl}\n  Agents API:    ${config.agentsApiUrl}${isLocalAgentsApiTarget(config) ? " (local gea agent dev)" : ` (${config.agentEnvironment})`}\n  Agent Slug:    ${config.agentSlug}\n  OAuth Client:  ${isOAuthConfigured(config) ? "configured (client_secret_basic)" : "NOT SET — open UI for OAuth App setup"}\n  Redirect URI:  ${config.oauthRedirectUri}\n  Workspace:     ${config.workspace || "(GEA OAuth consent selection)"}\n`,
    );
  });
}
