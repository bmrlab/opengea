import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createStudioServer,
  EXAMPLE_DIR,
  GEA_OAUTH_SCOPE_STRING,
} from "../app/server.ts";
import { parseFullOtlpTrace } from "../lib/trace-parser.ts";
import { parseRunUsagePayload } from "../lib/run-usage.ts";

const CLIENT_ID = "gea_oauth_client_demo_001";
const CLIENT_SECRET = "gea_oauth_secret_never_leak_to_browser";
const REDIRECT_URI = "http://127.0.0.1:4321/api/auth/callback";
const AUTH_CODE = "gea_code_test_123456";
const ACCESS_TOKEN_1 = "gea_at_first_token_secret";
const REFRESH_TOKEN_1 = "gea_rt_first_refresh_secret";
const ACCESS_TOKEN_2 = "gea_at_rotated_token_secret";
const REFRESH_TOKEN_2 = "gea_rt_rotated_refresh_secret";

const AGENT_ID = "019a0000-0000-7000-8000-000000000010";
const SESSION_ID = "019a0000-0000-7000-8000-000000000020";
const RUN_ID = "019a0000-0000-7000-8000-000000000030";
const PROJECT_ID = "019a0000-0000-7000-8000-000000000040";
const SCHEMA_ID = "019a0000-0000-7000-8000-000000000050";
const TRACE_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const ROOT_SPAN_ID = "1111111111111111";
const LLM_SPAN_ID = "2222222222222222";
const TOOL_SPAN_ID = "3333333333333333";
const COMPACTION_SPAN_ID = "4444444444444444";

async function readBodyText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readBodyJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readBodyText(req)).trim();
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function extractCookieHeader(res: Response): string {
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] })
    .getSetCookie;
  const list = getSetCookie ? getSetCookie.call(res.headers) : [];
  const pairs: string[] = [];
  for (const raw of list) {
    const first = raw.split(";")[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf("=");
    if (eq > 0 && first.slice(eq + 1) !== "") {
      pairs.push(first);
    }
  }
  return pairs.join("; ");
}

function createMockGeaOAuthAndApiBackend() {
  const seenRequests: Array<{ method: string; url: string; auth: string | undefined }> = [];
  const revokedTokens: string[] = [];
  let expectedCodeChallenge = "";
  let activeAccessToken = ACCESS_TOKEN_1;
  let activeRefreshToken = REFRESH_TOKEN_1;
  let tokenExchangeCount = 0;
  let refreshCount = 0;
  let discoveryHits = 0;

  const annotations: Array<{
    object: "builder.trace_annotation";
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
  }> = [];
  let annSeq = 1;

  const expectedBasic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`;

  const server = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? "127.0.0.1";
      const url = new URL(req.url ?? "/", `http://${host}`);
      seenRequests.push({
        method: req.method ?? "GET",
        url: `${url.pathname}${url.search}`,
        auth: req.headers.authorization,
      });

      // 1. Canonical OAuth 2.1 Discovery
      if (
        req.method === "GET" &&
        url.pathname === "/.well-known/oauth-authorization-server/api/auth"
      ) {
        discoveryHits += 1;
        const origin = `http://${host}`;
        sendJson(res, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
          token_endpoint: `${origin}/api/auth/oauth2/token`,
          userinfo_endpoint: `${origin}/api/auth/oauth2/userinfo`,
          revocation_endpoint: `${origin}/api/auth/oauth2/revoke`,
          code_challenge_methods_supported: ["S256"],
        });
        return;
      }

      // 2. OAuth Token Endpoint (authorization_code + refresh_token, HTTP Basic Auth)
      if (req.method === "POST" && url.pathname === "/api/auth/oauth2/token") {
        if (req.headers.authorization !== expectedBasic) {
          sendJson(res, 401, {
            error: "invalid_client",
            error_description: "Expected HTTP Basic client_secret_basic",
          });
          return;
        }
        const raw = await readBodyText(req);
        const form = new URLSearchParams(raw);
        const grantType = form.get("grant_type");

        if (grantType === "authorization_code") {
          assert.equal(form.get("code"), AUTH_CODE);
          assert.equal(form.get("redirect_uri"), REDIRECT_URI);
          const verifier = form.get("code_verifier") ?? "";
          const derived = createHash("sha256").update(verifier, "utf8").digest("base64url");
          assert.equal(
            derived,
            expectedCodeChallenge,
            "PKCE S256 code_verifier must match code_challenge",
          );
          tokenExchangeCount += 1;
          sendJson(res, 200, {
            access_token: activeAccessToken,
            refresh_token: activeRefreshToken,
            token_type: "Bearer",
            expires_in: 3600,
            scope: GEA_OAUTH_SCOPE_STRING,
            workspace: { slug: "fmcg-lab" },
          });
          return;
        }

        if (grantType === "refresh_token") {
          if (form.get("refresh_token") !== activeRefreshToken) {
            sendJson(res, 400, {
              error: "invalid_grant",
              error_description: "Refresh token mismatch",
            });
            return;
          }
          refreshCount += 1;
          activeAccessToken = ACCESS_TOKEN_2;
          activeRefreshToken = REFRESH_TOKEN_2;
          sendJson(res, 200, {
            access_token: activeAccessToken,
            refresh_token: activeRefreshToken,
            token_type: "Bearer",
            expires_in: 3600,
            scope: GEA_OAUTH_SCOPE_STRING,
          });
          return;
        }

        sendJson(res, 400, { error: "unsupported_grant_type" });
        return;
      }

      // 3. OAuth UserInfo
      if (req.method === "GET" && url.pathname === "/api/auth/oauth2/userinfo") {
        if (req.headers.authorization !== `Bearer ${activeAccessToken}`) {
          sendJson(res, 401, { error: "invalid_token" });
          return;
        }
        sendJson(res, 200, {
          sub: "user_019a_demo",
          name: "Lin Wei",
          email: "lin.wei@fmcg-lab.example",
        });
        return;
      }

      // 4. OAuth Revoke
      if (req.method === "POST" && url.pathname === "/api/auth/oauth2/revoke") {
        if (req.headers.authorization !== expectedBasic) {
          sendJson(res, 401, { error: "invalid_client" });
          return;
        }
        const form = new URLSearchParams(await readBodyText(req));
        const tok = form.get("token");
        if (tok) revokedTokens.push(tok);
        res.writeHead(200);
        res.end();
        return;
      }

      // 5. Protected GEA Open API V1 endpoints (require current active OAuth access token)
      if (req.headers.authorization !== `Bearer ${activeAccessToken}`) {
        sendJson(res, 401, {
          error: { code: "UNAUTHORIZED", message: "Access token expired or invalid" },
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v1/agents") {
        const envParam = url.searchParams.get("environment") ?? "production";
        sendJson(res, 200, {
          items: [
            {
              id: AGENT_ID,
              object: "agent",
              name: "ProductInnovation",
              slug: "product-innovation",
              environment: envParam,
            },
          ],
          next_cursor: null,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/v1/sessions") {
        const body = await readBodyJson(req);
        res.writeHead(201, {
          "content-type": "application/json; charset=utf-8",
          "x-gea-agent-session-id": SESSION_ID,
        });
        res.end(
          JSON.stringify({
            id: SESSION_ID,
            object: "agent.session",
            agent_id: body.agent_id ?? AGENT_ID,
            environment: body.environment ?? "production",
            title: body.title ?? "New Session",
            created_at: "2026-12-15T06:00:00.000Z",
            updated_at: "2026-12-15T06:00:00.000Z",
          }),
        );
        return;
      }

      if (
        req.method === "POST" &&
        url.pathname === `/api/v1/sessions/${SESSION_ID}/runs`
      ) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "x-gea-agent-session-id": SESSION_ID,
          "x-gea-agent-run-id": RUN_ID,
        });

        const frames = [
          {
            type: "data-run",
            transient: true,
            data: { session_id: SESSION_ID, run_id: RUN_ID },
          },
          { type: "start", messageId: "msg-001" },
          {
            type: "tool-input-available",
            toolCallId: "tc-1",
            toolName: "plan_research",
            input: { brief: "6-8元低糖乌龙茶" },
          },
          {
            type: "tool-output-available",
            toolCallId: "tc-1",
            output: { stepKey: "plan_research", status: "ok" },
          },
          {
            type: "data-context-compaction",
            id: "cmp-1",
            data: { status: "started" },
          },
          {
            type: "data-context-compaction",
            id: "cmp-1",
            data: { status: "ended" },
          },
          {
            type: "data-context-compaction",
            id: "completed:cmp-1",
            data: { status: "completed" },
          },
          { type: "text-start", id: "txt-1" },
          { type: "text-delta", id: "txt-1", delta: "## 推荐新品方案\n" },
          {
            type: "text-delta",
            id: "txt-1",
            delta: "首选：**云雾冷萃轻乌龙**（7.0 元）。",
          },
          { type: "text-end", id: "txt-1" },
          {
            type: "data-run-usage",
            transient: true,
            data: {
              runId: RUN_ID,
              usageComplete: true,
              totalUsage: {
                inputTokens: 12000,
                outputTokens: 1850,
                totalTokens: 13850,
              },
              modelCalls: [
                {
                  callId: "call-1",
                  runId: RUN_ID,
                  source: "agent",
                  model: "creative-reasoning-1.5",
                  status: "completed",
                  occurredAt: "2026-12-15T06:01:00.000Z",
                  usage: {
                    inputTokens: 5000,
                    outputTokens: 850,
                    totalTokens: 5850,
                    inputTokenDetails: {
                      noCacheTokens: 1500,
                      cacheReadTokens: 2500,
                      cacheWriteTokens: 1000,
                      cacheWriteByTtl: { "5m": 1000, "1h": 0 },
                    },
                    outputTokenDetails: {
                      textTokens: 650,
                      reasoningTokens: 200,
                    },
                  },
                },
                {
                  callId: "call-2",
                  runId: RUN_ID,
                  source: "agent",
                  model: "creative-reasoning-1.5",
                  status: "completed",
                  occurredAt: "2026-12-15T06:01:12.000Z",
                  usage: {
                    inputTokens: 7000,
                    outputTokens: 1000,
                    totalTokens: 8000,
                    inputTokenDetails: {
                      noCacheTokens: 500,
                      cacheReadTokens: 6500,
                      cacheWriteTokens: 0,
                    },
                    outputTokenDetails: {
                      textTokens: 820,
                      reasoningTokens: 180,
                    },
                  },
                },
              ],
            },
          },
          { type: "finish", finishReason: "stop" },
        ];

        for (const frame of frames) {
          res.write(`data: ${JSON.stringify(frame)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/v1/traces") {
        const runFilter = url.searchParams.get("run_id");
        const items =
          !runFilter || runFilter === RUN_ID
            ? [
                {
                  traceId: TRACE_ID,
                  runId: RUN_ID,
                  agentId: AGENT_ID,
                  sourceProjectId: PROJECT_ID,
                  environment: "production",
                  origin: "live",
                  startedAt: "2026-12-15T06:01:00.000Z",
                  endedAt: "2026-12-15T06:01:18.000Z",
                  executions: [{ runId: RUN_ID, source: "run", status: "finished" }],
                },
              ]
            : [];
        sendJson(res, 200, { items, next_cursor: null });
        return;
      }

      if (req.method === "GET" && url.pathname === `/api/v1/traces/${TRACE_ID}`) {
        assert.equal(url.searchParams.get("view"), "full");
        sendJson(res, 200, {
          trace: {
            traceId: TRACE_ID,
            runId: RUN_ID,
            agentId: AGENT_ID,
            sourceProjectId: PROJECT_ID,
            startedAt: "2026-12-15T06:01:00.000Z",
            endedAt: "2026-12-15T06:01:18.000Z",
          },
          data: {
            resourceSpans: [
              {
                scopeSpans: [
                  {
                    scope: { name: "@gea-ai/agent-sdk" },
                    spans: [
                      {
                        traceId: TRACE_ID,
                        spanId: ROOT_SPAN_ID,
                        name: "agent.run",
                        startTimeUnixNano: "1765778460000000000",
                        endTimeUnixNano: "1765778478000000000",
                        status: { code: 1 },
                        attributes: [],
                      },
                      {
                        traceId: TRACE_ID,
                        spanId: LLM_SPAN_ID,
                        parentSpanId: ROOT_SPAN_ID,
                        name: "ai.streamText",
                        startTimeUnixNano: "1765778461000000000",
                        endTimeUnixNano: "1765778466000000000",
                        status: { code: 1 },
                        attributes: [
                          { key: "gen_ai.request.model", value: { stringValue: "creative-reasoning-1.5" } },
                          { key: "gen_ai.response.model", value: { stringValue: "creative-reasoning-1.5" } },
                          { key: "gen_ai.usage.input_tokens", value: { intValue: "12000" } },
                          { key: "gen_ai.usage.output_tokens", value: { intValue: "1850" } },
                        ],
                      },
                      {
                        traceId: TRACE_ID,
                        spanId: TOOL_SPAN_ID,
                        parentSpanId: ROOT_SPAN_ID,
                        name: "tool:plan_research",
                        startTimeUnixNano: "1765778466500000000",
                        endTimeUnixNano: "1765778469000000000",
                        status: { code: 1 },
                        attributes: [
                          { key: "gen_ai.tool.name", value: { stringValue: "plan_research" } },
                          { key: "gen_ai.tool.call.id", value: { stringValue: "tc-1" } },
                          {
                            key: "gen_ai.tool.call.arguments",
                            value: { stringValue: '{"brief":"6-8元低糖乌龙茶"}' },
                          },
                          {
                            key: "gen_ai.tool.call.result",
                            value: { stringValue: '{"stepKey":"plan_research"}' },
                          },
                        ],
                      },
                      {
                        traceId: TRACE_ID,
                        spanId: COMPACTION_SPAN_ID,
                        parentSpanId: ROOT_SPAN_ID,
                        name: "context.compaction",
                        startTimeUnixNano: "1765778470000000000",
                        endTimeUnixNano: "1765778472500000000",
                        status: { code: 1 },
                        attributes: [
                          { key: "gea.context.compaction.trigger", value: { stringValue: "token_threshold" } },
                          { key: "gea.context.compaction.outcome", value: { stringValue: "applied" } },
                          { key: "gea.context.compaction.finish_reason", value: { stringValue: "stop" } },
                          { key: "gea.context.tokens.estimate", value: { intValue: "84200" } },
                          { key: "gea.context.tokens.threshold", value: { intValue: "80000" } },
                          { key: "gea.context.tokens.retained_estimate", value: { intValue: "21400" } },
                          { key: "gea.context.tokens.retained_budget", value: { intValue: "24000" } },
                          { key: "gea.context.tokens.retained_over_budget", value: { boolValue: false } },
                          { key: "gea.context.tokens.usage_scale", value: { doubleValue: 1.05 } },
                          { key: "gea.context.messages.compacted_count", value: { intValue: "18" } },
                          { key: "gea.context.messages.output_count", value: { intValue: "6" } },
                          { key: "gea.context.groups.preserved", value: { intValue: "3" } },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          nextCursor: null,
        });
        return;
      }

      if (
        req.method === "GET" &&
        url.pathname === `/api/v1/traces/${TRACE_ID}/annotation-context`
      ) {
        sendJson(res, 200, {
          object: "builder.trace_annotation_context",
          mode: "all",
          keys: ["concept-differentiation"],
          schema_ids: [SCHEMA_ID],
          editable_schemas: [
            {
              object: "builder.annotation_schema",
              id: SCHEMA_ID,
              project_id: PROJECT_ID,
              key: "concept-differentiation",
              title: "Concept Differentiation",
              description: "Score 1-5 on differentiation across 3 concepts.",
              type: "numeric",
              config: { min: 1, max: 5 },
              archived_at: null,
              created_by_user_id: null,
              created_at: "2026-12-15T00:00:00.000Z",
              updated_at: "2026-12-15T00:00:00.000Z",
            },
          ],
          historical_schemas: [],
          sources: [],
          reason: null,
        });
        return;
      }

      if (
        req.method === "GET" &&
        url.pathname === `/api/v1/traces/${TRACE_ID}/annotations`
      ) {
        sendJson(res, 200, { items: annotations, next_cursor: null });
        return;
      }

      if (
        req.method === "PUT" &&
        url.pathname === `/api/v1/traces/${TRACE_ID}/annotations`
      ) {
        const body = await readBodyJson(req);
        const created = {
          object: "builder.trace_annotation" as const,
          id: `019a0000-0000-7000-8000-00000000010${annSeq++}`,
          trace_id: TRACE_ID,
          span_id: typeof body.span_id === "string" ? body.span_id : null,
          artifact_id: null,
          key: typeof body.key === "string" ? body.key : null,
          schema_id: typeof body.schema_id === "string" ? body.schema_id : null,
          kind: body.kind === "correction" ? ("correction" as const) : null,
          value: body.value as boolean | number | string,
          created_by_user_id: "user_019a_demo",
          created_by_user_name: "Lin Wei",
          created_at: "2026-12-15T06:02:00.000Z",
          updated_at: "2026-12-15T06:02:00.000Z",
        };
        annotations.unshift(created);
        sendJson(res, 200, created);
        return;
      }

      if (
        req.method === "DELETE" &&
        url.pathname.startsWith(`/api/v1/traces/${TRACE_ID}/annotations/`)
      ) {
        const annId = url.pathname.split("/").pop();
        const idx = annotations.findIndex((a) => a.id === annId);
        if (idx >= 0) annotations.splice(idx, 1);
        sendJson(res, 200, { deleted: true });
        return;
      }

      sendJson(res, 404, { error: { code: "NOT_FOUND", message: url.pathname } });
    })();
  });

  return {
    server,
    seenRequests,
    revokedTokens,
    setExpectedCodeChallenge: (val: string) => {
      expectedCodeChallenge = val;
    },
    expireFirstAccessToken: () => {
      activeAccessToken = "expired_force_refresh";
    },
    getStats: () => ({ discoveryHits, tokenExchangeCount, refreshCount }),
  };
}

test("Full GEA OAuth 2.1 + PKCE lifecycle: login -> callback -> session -> SSE chat & prompt cache -> OTLP compaction trace -> annotations -> 401 refresh rotation -> logout revocation", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "gea-pi-oauth-test-"));
  const usageCachePath = join(workDir, "run-usage.json");
  const mockGea = createMockGeaOAuthAndApiBackend();

  await new Promise<void>((r) => mockGea.server.listen(0, "127.0.0.1", r));
  const mockPort = (mockGea.server.address() as AddressInfo).port;
  const mockBaseUrl = `http://127.0.0.1:${mockPort}`;

  const { server: bffServer } = createStudioServer({
    geaBaseUrl: mockBaseUrl,
    agentsApiUrl: mockBaseUrl,
    appUrl: "https://musegea.com",
    oauthClientId: CLIENT_ID,
    oauthClientSecret: CLIENT_SECRET,
    oauthRedirectUri: REDIRECT_URI,
    workspace: "",
    agentSlug: "product-innovation",
    defaultAgentId: AGENT_ID,
    agentEnvironment: "preview",
    projectId: PROJECT_ID,
    distDir: resolve(EXAMPLE_DIR, "app/dist"),
    usageCachePath,
  });

  await new Promise<void>((r) => bffServer.listen(0, "127.0.0.1", r));
  const bffPort = (bffServer.address() as AddressInfo).port;
  const bffBase = `http://127.0.0.1:${bffPort}`;

  try {
    // 1. Before sign-in: /api/auth/session reports configured=true, authenticated=false; /api/gea/* returns 401
    const preSession = (await (
      await fetch(`${bffBase}/api/auth/session`)
    ).json()) as { configured: boolean; authenticated: boolean; user: unknown };
    assert.equal(preSession.configured, true);
    assert.equal(preSession.authenticated, false);
    assert.equal(preSession.user, null);

    const unauthProxy = await fetch(`${bffBase}/api/gea/agents`);
    assert.equal(unauthProxy.status, 401);

    // 2. GET /api/auth/login -> 302 to GEA authorize with PKCE S256, state, nonce, exact 8 scopes (no projects:read)
    const loginRes = await fetch(`${bffBase}/api/auth/login`, {
      redirect: "manual",
    });
    assert.equal(loginRes.status, 302);
    const authLoc = loginRes.headers.get("location");
    assert.ok(authLoc);
    const authUrl = new URL(authLoc);
    assert.equal(authUrl.pathname, "/api/auth/oauth2/authorize");
    assert.equal(authUrl.searchParams.get("response_type"), "code");
    assert.equal(authUrl.searchParams.get("client_id"), CLIENT_ID);
    assert.equal(authUrl.searchParams.get("redirect_uri"), REDIRECT_URI);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    const challenge = authUrl.searchParams.get("code_challenge") ?? "";
    const state = authUrl.searchParams.get("state") ?? "";
    const nonce = authUrl.searchParams.get("nonce") ?? "";
    assert.ok(challenge.length >= 43);
    assert.ok(state.length >= 20);
    assert.ok(nonce.length >= 20);

    const requestedScopes = (authUrl.searchParams.get("scope") ?? "").split(" ");
    assert.deepEqual(requestedScopes, GEA_OAUTH_SCOPE_STRING.split(" "));
    assert.equal(
      requestedScopes.includes("projects:read"),
      false,
      "Must never request unsupported projects:read scope",
    );
    assert.equal(
      authUrl.searchParams.get("authorization_details"),
      JSON.stringify([{ type: "gea_workspace", selection: "required" }]),
      "Must automatically request native GEA workspace selection when GEA_WORKSPACE is unset",
    );

    const txnCookie = extractCookieHeader(loginRes);
    assert.ok(txnCookie.includes("gea_oauth_txn="));
    mockGea.setExpectedCodeChallenge(challenge);

    // 3. Callback CSRF / error handling
    const badStateRes = await fetch(
      `${bffBase}/api/auth/callback?code=${AUTH_CODE}&state=wrong_state`,
      { redirect: "manual", headers: { cookie: txnCookie } },
    );
    assert.equal(badStateRes.status, 302);
    assert.equal(badStateRes.headers.get("location"), "/?auth_error=invalid_state");

    const oauthErrRes = await fetch(
      `${bffBase}/api/auth/callback?error=access_denied&error_description=User+cancelled`,
      { redirect: "manual", headers: { cookie: txnCookie } },
    );
    assert.equal(oauthErrRes.status, 302);
    assert.ok(
      (oauthErrRes.headers.get("location") ?? "").includes("auth_error=access_denied"),
    );

    // 4. Valid OAuth callback -> token exchange (Basic + PKCE verifier) + userinfo + HttpOnly session cookie
    const cbRes = await fetch(
      `${bffBase}/api/auth/callback?code=${AUTH_CODE}&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { cookie: txnCookie } },
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get("location"), "/");
    const sessionCookie = extractCookieHeader(cbRes);
    assert.ok(sessionCookie.includes("gea_studio_session="));

    // 5. /api/auth/session returns user + workspace from OAuth token, NEVER leaking tokens or secret
    const sessRes = await fetch(`${bffBase}/api/auth/session`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(sessRes.status, 200);
    const sessText = await sessRes.text();
    assert.equal(sessText.includes(CLIENT_SECRET), false, "Client secret must NEVER leak");
    assert.equal(sessText.includes(ACCESS_TOKEN_1), false, "Access token must NEVER leak");
    assert.equal(sessText.includes(REFRESH_TOKEN_1), false, "Refresh token must NEVER leak");
    const sessJson = JSON.parse(sessText) as {
      configured: boolean;
      authenticated: boolean;
      workspace: string;
      workspaceBound: boolean;
      user: { name: string; email: string };
    };
    assert.equal(sessJson.configured, true);
    assert.equal(sessJson.authenticated, true);
    assert.equal(sessJson.workspace, "fmcg-lab");
    assert.equal(sessJson.workspaceBound, true);
    assert.equal(sessJson.user.name, "Lin Wei");
    assert.equal(sessJson.user.email, "lin.wei@fmcg-lab.example");

    // 6. Authenticated Agents (preview + production), Sessions, SSE Chat Run + Prompt Cache persistence + OTLP Trace + Annotations
    const agentsPreviewRes = await fetch(
      `${bffBase}/api/gea/agents?environment=preview`,
      { headers: { cookie: sessionCookie } },
    );
    assert.equal(agentsPreviewRes.status, 200);
    const agentsPreviewJson = (await agentsPreviewRes.json()) as {
      items: Array<{ id: string; environment: string }>;
    };
    assert.equal(agentsPreviewJson.items[0]?.id, AGENT_ID);
    assert.equal(agentsPreviewJson.items[0]?.environment, "preview");

    const createSessRes = await fetch(`${bffBase}/api/gea/sessions`, {
      method: "POST",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({
        agent_id: AGENT_ID,
        environment: "preview",
        title: "Preview debug chat",
      }),
    });
    assert.equal(createSessRes.status, 201);
    const createdSessJson = (await createSessRes.json()) as {
      id: string;
      environment: string;
    };
    assert.equal(createdSessJson.environment, "preview");
    // Workspace-bound token must NOT inject a conflicting ?workspace= on /sessions
    const sessReq = mockGea.seenRequests.find(
      (r) => r.method === "POST" && r.url.startsWith("/api/v1/sessions"),
    );
    assert.ok(sessReq);
    assert.equal(sessReq.url.includes("workspace="), false);

    const runRes = await fetch(`${bffBase}/api/gea/sessions/${SESSION_ID}/runs`, {
      method: "POST",
      headers: {
        cookie: sessionCookie,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ input: "设计 6-8 元低糖乌龙茶", stream: true }),
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.headers.get("x-gea-agent-run-id"), RUN_ID);
    const sseText = await runRes.text();
    assert.ok(sseText.includes('"type":"data-context-compaction"'));
    assert.ok(sseText.includes('"type":"data-run-usage"'));
    assert.ok(sseText.includes("data: [DONE]"));

    const usageRes = await fetch(`${bffBase}/api/run-usage/${RUN_ID}`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(usageRes.status, 200);
    const usageBody = (await usageRes.json()) as {
      found: boolean;
      usage: ReturnType<typeof parseRunUsagePayload>;
    };
    assert.equal(usageBody.found, true);
    assert.equal(usageBody.usage?.promptCache.cacheReadTokens, 9000);
    assert.equal(usageBody.usage?.promptCache.cacheHitRate, 9000 / 12000);
    assert.equal(usageBody.usage?.compactionEvents.length, 3);
    const diskJson = JSON.parse(await readFile(usageCachePath, "utf8")) as Record<string, unknown>;
    assert.ok(diskJson[RUN_ID]);

    const fullTraceRes = await fetch(
      `${bffBase}/api/gea/traces/${TRACE_ID}?view=full&limit=200`,
      { headers: { cookie: sessionCookie } },
    );
    assert.equal(fullTraceRes.status, 200);
    const parsedTrace = parseFullOtlpTrace(await fullTraceRes.json());
    assert.equal(parsedTrace.summary.compactionCount, 1);
    assert.equal(parsedTrace.summary.compactionSpans[0]?.compaction?.outcome, "applied");
    assert.equal(parsedTrace.summary.compactionSpans[0]?.compaction?.tokensEstimate, 84200);
    assert.equal(parsedTrace.summary.compactionSpans[0]?.compaction?.retainedEstimate, 21400);

    // Whole-trace & Span-targeted annotations + DELETE
    const putSpan = await fetch(`${bffBase}/api/gea/traces/${TRACE_ID}/annotations`, {
      method: "PUT",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({
        span_id: COMPACTION_SPAN_ID,
        key: "compaction-quality",
        value: 5,
      }),
    });
    assert.equal(putSpan.status, 200);
    const createdAnn = (await putSpan.json()) as { id: string; span_id: string };
    assert.equal(createdAnn.span_id, COMPACTION_SPAN_ID);

    const delRes = await fetch(
      `${bffBase}/api/gea/traces/${TRACE_ID}/annotations/${createdAnn.id}`,
      { method: "DELETE", headers: { cookie: sessionCookie } },
    );
    assert.equal(delRes.status, 200);

    // 7. Automatic 401 refresh-token rotation
    mockGea.expireFirstAccessToken();
    const afterExpiry = await fetch(`${bffBase}/api/gea/agents`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(
      afterExpiry.status,
      200,
      "BFF should transparently refresh rotating refresh token on upstream 401",
    );
    const stats = mockGea.getStats();
    assert.equal(stats.discoveryHits >= 1, true);
    assert.equal(stats.tokenExchangeCount, 1);
    assert.equal(stats.refreshCount, 1);

    // 8. Logout revokes rotated refresh + access tokens and destroys session
    const logoutRes = await fetch(`${bffBase}/api/auth/logout`, {
      method: "POST",
      headers: { cookie: sessionCookie },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(mockGea.revokedTokens.includes(REFRESH_TOKEN_2));
    assert.ok(mockGea.revokedTokens.includes(ACCESS_TOKEN_2));

    const postLogoutSess = (await (
      await fetch(`${bffBase}/api/auth/session`, {
        headers: { cookie: sessionCookie },
      })
    ).json()) as { authenticated: boolean };
    assert.equal(postLogoutSess.authenticated, false);

    const postLogoutProxy = await fetch(`${bffBase}/api/gea/agents`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(postLogoutProxy.status, 401);

    // 9. Built SPA smoke check (/ and /v3 serve the React Studio SPA)
    const htmlRes = await fetch(`${bffBase}/v3`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('<div id="root"></div>'));
  } finally {
    await new Promise<void>((r) => bffServer.close(() => r()));
    await new Promise<void>((r) => mockGea.server.close(() => r()));
    await rm(workDir, { recursive: true, force: true });
  }
});

test("12-Factor GEA_AGENTS_API_URL routes /api/gea/* (including /agents and /traces) to configured local gateway with cloud OAuth token and returns 502 AGENTS_API_UNREACHABLE when offline", async () => {
  const mockCloud = createMockGeaOAuthAndApiBackend();
  await new Promise<void>((r) => mockCloud.server.listen(0, "127.0.0.1", r));
  const cloudBase = `http://127.0.0.1:${(mockCloud.server.address() as AddressInfo).port}`;

  // Minimal mock local `gea agent dev` gateway on loopback
  const localSeen: Array<{ url: string; auth: string | undefined }> = [];
  const mockLocal = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    localSeen.push({ url: `${url.pathname}${url.search}`, auth: req.headers.authorization });
    if (req.method === "GET" && url.pathname === "/api/v1/agents") {
      sendJson(res, 200, {
        items: [{ id: AGENT_ID, name: "ProductInnovation", slug: "product-innovation", environment: "local" }],
        next_cursor: null,
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v1/traces") {
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Traces not exposed yet" } });
      return;
    }
    sendJson(res, 404, { error: { code: "NOT_FOUND" } });
  });
  await new Promise<void>((r) => mockLocal.listen(0, "127.0.0.1", r));
  const localPort = (mockLocal.address() as AddressInfo).port;
  const localBase = `http://127.0.0.1:${localPort}`;

  const { server: bff } = createStudioServer({
    geaBaseUrl: cloudBase,
    agentsApiUrl: localBase,
    oauthClientId: CLIENT_ID,
    oauthClientSecret: CLIENT_SECRET,
    oauthRedirectUri: REDIRECT_URI,
    workspace: "",
    agentSlug: "product-innovation",
  });
  await new Promise<void>((r) => bff.listen(0, "127.0.0.1", r));
  const bffBase = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;

  try {
    // Sign in via cloud OAuth 2.1 + PKCE
    const loginRes = await fetch(`${bffBase}/api/auth/login`, { redirect: "manual" });
    const authUrl = new URL(loginRes.headers.get("location")!);
    mockCloud.setExpectedCodeChallenge(authUrl.searchParams.get("code_challenge")!);
    const state = authUrl.searchParams.get("state")!;
    const txnCookie = extractCookieHeader(loginRes);
    const cbRes = await fetch(
      `${bffBase}/api/auth/callback?code=${AUTH_CODE}&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { cookie: txnCookie } },
    );
    const sessionCookie = extractCookieHeader(cbRes);

    // /api/auth/session reports 12-Factor backend target metadata
    const sess = (await (
      await fetch(`${bffBase}/api/auth/session`, { headers: { cookie: sessionCookie } })
    ).json()) as { isLocalBackend: boolean; agentsApiUrl: string; agentSlug: string };
    assert.equal(sess.isLocalBackend, true);
    assert.equal(sess.agentsApiUrl, localBase);
    assert.equal(sess.agentSlug, "product-innovation");

    // Uniform /api/gea/agents and /api/gea/traces route to GEA_AGENTS_API_URL (no x-gea-target header needed!)
    const localRes = await fetch(`${bffBase}/api/gea/agents`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(localRes.status, 200);
    const localJson = (await localRes.json()) as { items: Array<{ name: string }> };
    assert.equal(localJson.items[0]?.name, "ProductInnovation");

    const traceRes = await fetch(`${bffBase}/api/gea/traces?run_id=${RUN_ID}`, {
      headers: { cookie: sessionCookie },
    });
    // Local gateway is tried first; when local returns 404, BFF seamlessly falls through to cloud GEA /api/v1/traces
    assert.equal(traceRes.status, 200);
    assert.equal(localSeen.length, 2);
    assert.equal(localSeen[0]?.url, "/api/v1/agents");
    assert.equal(localSeen[0]?.auth, `Bearer ${ACCESS_TOKEN_1}`);
    assert.equal(localSeen[1]?.url, `/api/v1/traces?run_id=${RUN_ID}`);

    // Shut down local gateway -> BFF returns clear 502 AGENTS_API_UNREACHABLE
    await new Promise<void>((r) => mockLocal.close(() => r()));
    const offlineRes = await fetch(`${bffBase}/api/gea/agents`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(offlineRes.status, 502);
    const offlineBody = (await offlineRes.json()) as { error: { code: string } };
    assert.equal(offlineBody.error.code, "AGENTS_API_UNREACHABLE");
  } finally {
    await new Promise<void>((r) => bff.close(() => r()));
    await new Promise<void>((r) => mockCloud.server.close(() => r()));
    if (mockLocal.listening) {
      await new Promise<void>((r) => mockLocal.close(() => r()));
    }
  }
});

test("BFF returns configured=false and 503 OAUTH_NOT_CONFIGURED when OAuth credentials are unset", async () => {
  const { server } = createStudioServer({
    geaBaseUrl: "https://musegea.com",
    oauthClientId: "",
    oauthClientSecret: "",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const sess = (await (await fetch(`${base}/api/auth/session`)).json()) as {
      configured: boolean;
      authenticated: boolean;
    };
    assert.equal(sess.configured, false);
    assert.equal(sess.authenticated, false);

    const proxyRes = await fetch(`${base}/api/gea/agents`);
    assert.equal(proxyRes.status, 503);
    const errBody = (await proxyRes.json()) as { error: { code: string } };
    assert.equal(errBody.error.code, "OAUTH_NOT_CONFIGURED");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
