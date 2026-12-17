import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { resolveStrictAppAgent } from "../lib/agent-resolver.ts";
import {
  DEFAULT_TRACE_RETRY_DELAYS_MS,
  loadTraceWithBoundedRetry,
} from "../lib/trace-loader.ts";
import { parseFullOtlpTrace } from "../lib/trace-parser.ts";
import { createStudioServer, EXAMPLE_DIR, GEA_OAUTH_SCOPE_STRING } from "../app/server.ts";

test("resolveStrictAppAgent NEVER falls back to GEA-Chat when configured product-innovation agent is missing", () => {
  const onlyGeaChat = [
    {
      id: "019a0000-0000-7000-8000-000000000999",
      name: "GEA-Chat",
      slug: "gea-chat",
      environment: "production",
    },
  ];
  const miss = resolveStrictAppAgent(onlyGeaChat, {
    agentSlug: "product-innovation",
  });
  assert.equal(miss.ok, false);
  assert.equal(miss.code, "AGENT_NOT_FOUND");
  assert.equal(miss.expectedSlug, "product-innovation");
  assert.equal(miss.availableAgents.length, 1);
  assert.equal(miss.availableAgents[0]?.name, "GEA-Chat");

  // Matches ProductInnovation case-insensitively by name/slug/key/id
  const withPi = [
    ...onlyGeaChat,
    {
      id: "019a0000-0000-7000-8000-000000000010",
      name: "ProductInnovation",
      environment: "preview",
    },
  ];
  const hit = resolveStrictAppAgent(withPi, {
    agentSlug: "product-innovation",
  });
  assert.equal(hit.ok, true);
  assert.equal(hit.agent.name, "ProductInnovation");
});

test("GET /api/agent refuses GEA-Chat fallback and returns structured 404 AGENT_NOT_FOUND payload", async () => {
  const clientId = "client_strict_test";
  const clientSecret = "secret_strict_test";
  const redirectUri = "http://127.0.0.1:4321/api/auth/callback";
  let expectedChallenge = "";

  const mockGea = createServer((req, res) => {
    const host = req.headers.host ?? "127.0.0.1";
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth") {
      const origin = `http://${host}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
          token_endpoint: `${origin}/api/auth/oauth2/token`,
          userinfo_endpoint: `${origin}/api/auth/oauth2/userinfo`,
          revocation_endpoint: `${origin}/api/auth/oauth2/revoke`,
        }),
      );
      return;
    }
    if (url.pathname === "/api/auth/oauth2/token") {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const verifier = form.get("code_verifier") ?? "";
        const derived = createHash("sha256").update(verifier).digest("base64url");
        assert.equal(derived, expectedChallenge);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "at_strict",
            refresh_token: "rt_strict",
            expires_in: 3600,
            scope: GEA_OAUTH_SCOPE_STRING,
            workspace: { slug: "playground" },
          }),
        );
      });
      return;
    }
    if (url.pathname === "/api/auth/oauth2/userinfo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sub: "u1", name: "Tester" }));
      return;
    }
    if (url.pathname === "/api/v1/agents") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          items: [{ id: "agent-chat", name: "GEA-Chat", slug: "gea-chat" }],
          next_cursor: null,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => mockGea.listen(0, "127.0.0.1", r));
  const mockBase = `http://127.0.0.1:${(mockGea.address() as AddressInfo).port}`;

  const { server: bff } = createStudioServer({
    geaBaseUrl: mockBase,
    agentsApiUrl: mockBase,
    oauthClientId: clientId,
    oauthClientSecret: clientSecret,
    oauthRedirectUri: redirectUri,
    workspace: "",
    agentSlug: "product-innovation",
    agentEnvironment: "production",
  });
  await new Promise<void>((r) => bff.listen(0, "127.0.0.1", r));
  const bffBase = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;

  try {
    const login = await fetch(`${bffBase}/api/auth/login`, { redirect: "manual" });
    const authUrl = new URL(login.headers.get("location")!);
    expectedChallenge = authUrl.searchParams.get("code_challenge")!;
    const state = authUrl.searchParams.get("state")!;
    const getSetCookie = (login.headers as Headers & { getSetCookie?: () => string[] })
      .getSetCookie;
    const txnCookie = (getSetCookie?.call(login.headers) ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");
    const cb = await fetch(
      `${bffBase}/api/auth/callback?code=ok&state=${encodeURIComponent(state)}`,
      { redirect: "manual", headers: { cookie: txnCookie } },
    );
    const sessCookie = (
      (cb.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.call(
        cb.headers,
      ) ?? []
    )
      .map((c) => c.split(";")[0])
      .filter((p) => p && !p.endsWith("="))
      .join("; ");

    const agentRes = await fetch(`${bffBase}/api/agent`, {
      headers: { cookie: sessCookie },
    });
    assert.equal(agentRes.status, 404);
    const body = (await agentRes.json()) as {
      found: boolean;
      expectedSlug: string;
      endpoint: string;
      availableAgents: Array<{ name: string }>;
      error: { code: string };
    };
    assert.equal(body.found, false);
    assert.equal(body.error.code, "AGENT_NOT_FOUND");
    assert.equal(body.expectedSlug, "product-innovation");
    assert.equal(body.endpoint, mockBase);
    assert.equal(body.availableAgents[0]?.name, "GEA-Chat");
  } finally {
    await new Promise<void>((r) => bff.close(() => r()));
    await new Promise<void>((r) => mockGea.close(() => r()));
  }
});

test("TraceDrawer loader performs a SINGLE fetch for a settled trace and NEVER enters an infinite re-fetch loop", async () => {
  let listCalls = 0;
  let fullTraceCalls = 0;
  let annCalls = 0;
  const sleeps: number[] = [];

  const result = await loadTraceWithBoundedRetry({
    runId: "run-settled-1",
    knownTraceId: null,
    projectId: "proj-1",
    retryDelaysMs: DEFAULT_TRACE_RETRY_DELAYS_MS,
    adapter: {
      listTracesByRunId: async () => {
        listCalls += 1;
        return { items: [{ traceId: "a1b2c3d4e5f60718293a4b5c6d7e8f90" }] };
      },
      getFullTrace: async (traceId) => {
        fullTraceCalls += 1;
        return parseFullOtlpTrace({
          trace: { traceId, sourceProjectId: "proj-1" },
          data: {
            resourceSpans: [
              {
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId,
                        spanId: "1111111111111111",
                        name: "agent.run",
                        startTimeUnixNano: "1765778460000000000",
                        endTimeUnixNano: "1765778462000000000",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        });
      },
      listAnnotations: async () => {
        annCalls += 1;
        return [];
      },
      getAnnotationContext: async () => null,
      extractTraceId: (item) => item.traceId,
      extractSpanCount: (t) => t.summary.spanCount,
      extractSourceProjectId: (t) => t.summary.sourceProjectId,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    },
  });

  assert.equal(result.status, "loaded");
  assert.equal(result.attempts, 1);
  assert.equal(listCalls, 1, "must fetch trace list exactly once");
  assert.equal(fullTraceCalls, 1, "must fetch full trace exactly once");
  assert.equal(annCalls, 1, "must fetch annotations exactly once");
  assert.deepEqual(sleeps, []);

  // Verify TraceDrawer.tsx useEffect depends strictly on primitive [runId, config.projectId, refreshNonce]
  const drawerSrc = await readFile(
    resolve(EXAMPLE_DIR, "app/src/components/TraceDrawer.tsx"),
    "utf8",
  );
  assert.ok(
    drawerSrc.includes("}, [runId, config.projectId, refreshNonce]);"),
    "TraceDrawer main load effect must only depend on primitive [runId, config.projectId, refreshNonce]",
  );
});

test("TraceDrawer loader uses bounded backoff [1500, 3000, 5000] and STOPS permanently when trace is not yet ingested or 404/501", async () => {
  // Case A: empty trace list -> max 3 retries then stops permanently
  let listCalls = 0;
  const delays: number[] = [];
  const exhausted = await loadTraceWithBoundedRetry({
    runId: "run-ingesting",
    retryDelaysMs: DEFAULT_TRACE_RETRY_DELAYS_MS,
    adapter: {
      listTracesByRunId: async () => {
        listCalls += 1;
        return { items: [] };
      },
      getFullTrace: async () => {
        throw new Error("should not call getFullTrace when no traceId");
      },
      listAnnotations: async () => [],
      getAnnotationContext: async () => null,
      extractTraceId: (item: { traceId: string }) => item.traceId,
      extractSpanCount: () => 0,
      extractSourceProjectId: () => null,
      sleep: async (ms) => {
        delays.push(ms);
      },
    },
  });

  assert.equal(exhausted.status, "pending_exhausted");
  assert.equal(exhausted.attempts, 4);
  assert.equal(listCalls, 4);
  assert.deepEqual(delays, [1500, 3000, 5000]);

  // Case B: 404/501 unsupported -> stops immediately on attempt 1 with zero retries
  let unsupportedCalls = 0;
  const unsupportedDelays: number[] = [];
  const unsupported = await loadTraceWithBoundedRetry({
    runId: "run-local-no-traces",
    retryDelaysMs: DEFAULT_TRACE_RETRY_DELAYS_MS,
    adapter: {
      listTracesByRunId: async () => {
        unsupportedCalls += 1;
        return { items: [], unsupportedStatus: 404 };
      },
      getFullTrace: async () => {
        throw new Error("should not call");
      },
      listAnnotations: async () => [],
      getAnnotationContext: async () => null,
      extractTraceId: (item: { traceId: string }) => item.traceId,
      extractSpanCount: () => 0,
      extractSourceProjectId: () => null,
      sleep: async (ms) => {
        unsupportedDelays.push(ms);
      },
    },
  });

  assert.equal(unsupported.status, "unsupported");
  assert.equal(unsupported.unsupportedStatus, 404);
  assert.equal(unsupportedCalls, 1);
  assert.deepEqual(unsupportedDelays, []);
});
