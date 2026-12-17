import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { buildEmptyLiveEvolutionStory } from "../lib/evolution-story.ts";
import {
  clearLocalTraceIndexCache,
  deriveSessionTitleFromMessages,
  findLocalTracesByRunId,
  readLocalOtlpTraceFull,
} from "../lib/local-trace-index.ts";
import { parseFullOtlpTrace } from "../lib/trace-parser.ts";
import { formatStructuredReviewValue } from "../lib/structured-annotation.ts";
import { instructionsV1, instructionsV2, instructionsV3 } from "../instructions.ts";
import { createStudioServer, EXAMPLE_DIR, GEA_OAUTH_SCOPE_STRING } from "../app/server.ts";

test("Zero-Sugar Sparkling Tea frozen snapshot + live evolution Prompt Diffs contain ZERO hardcoded fake scores", async () => {
  const snapshotRaw = JSON.parse(
    await readFile(
      resolve(EXAMPLE_DIR, "eval/fixtures/research-snapshots/zero-sugar-sparkling-tea.json"),
      "utf8",
    ),
  ) as { snapshotId: string; evidenceCards: Array<{ evidenceId: string; claim: string }> };

  assert.equal(snapshotRaw.snapshotId, "zero-sugar-sparkling-tea");
  assert.ok(snapshotRaw.evidenceCards.length >= 5);

  const story = buildEmptyLiveEvolutionStory();
  assert.equal(story.heroCase.caseId, "zero-sugar-sparkling-tea");
  assert.equal(story.source, "gea-open-api-live");
  assert.deepEqual(
    story.versions.map((v) => v.version),
    ["v1", "v2", "v3"],
  );
  // Must start honestly at 0 / null — never hardcoded 64 / 82 / 94
  for (const v of story.versions) {
    assert.equal(v.avgScorePct, null);
    assert.equal(v.sessionCount, 0);
    assert.equal(v.annotationCount, 0);
  }

  assert.ok(story.diffs.v1ToV2.addedCount > 0 && story.diffs.v1ToV2.removedCount > 0);
  assert.ok(story.diffs.v2ToV3.addedCount > 0 && story.diffs.v2ToV3.removedCount > 0);
  assert.notEqual(instructionsV1, instructionsV2);
  assert.notEqual(instructionsV2, instructionsV3);
  assert.ok(instructionsV2.includes("food-compliance-redlines"));
  assert.ok(instructionsV3.includes("cvs-channel-benchmarks"));
  assert.ok(instructionsV3.includes("python3"));
});

test("parseFullOtlpTrace extracts OTel cache_read / cache_creation attrs and Span Input/Output previews", () => {
  const trace = parseFullOtlpTrace({
    trace: { traceId: "a1b2c3d4e5f60718293a4b5c6d7e8f90", runId: "run-cache-1" },
    data: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
                  spanId: "2222222222222222",
                  name: "ai.streamText.doStream",
                  startTimeUnixNano: "1765778461000000000",
                  endTimeUnixNano: "1765778462780000000",
                  attributes: [
                    { key: "gen_ai.response.model", value: { stringValue: "creative-reasoning-1.5" } },
                    { key: "gen_ai.usage.input_tokens", value: { intValue: "4706" } },
                    { key: "gen_ai.usage.output_tokens", value: { intValue: "30" } },
                    { key: "gen_ai.usage.cache_read.input_tokens", value: { intValue: "3200" } },
                    { key: "gen_ai.usage.cache_creation.input_tokens", value: { intValue: "640" } },
                    { key: "gen_ai.prompt", value: { stringValue: "设计一款无糖气泡茶" } },
                    { key: "ai.response.text", value: { stringValue: "首选冷萃鸭屎香微气泡茶" } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  });

  assert.equal(trace.summary.otelCacheReadTokens, 3200);
  assert.equal(trace.summary.otelCacheWriteTokens, 640);
  assert.equal(trace.spans[0]?.llm?.cacheReadTokens, 3200);
  assert.equal(trace.spans[0]?.llm?.cacheWriteTokens, 640);
  assert.equal(trace.spans[0]?.inputPreview, "设计一款无糖气泡茶");
  assert.equal(trace.spans[0]?.outputPreview, "首选冷萃鸭屎香微气泡茶");
});

test("BFF GET /api/agents/versions resolves v1/v2/v3, GET /api/evolution aggregates REAL GEA sessions/traces/annotations, and POST /api/benchmark/add persists case", async () => {
  const clientId = "client_v3_test";
  const clientSecret = "secret_v3_test";
  const redirectUri = "http://127.0.0.1:4321/api/auth/callback";
  const benchPath = resolve(tmpdir(), `opengea-bench-test-${Date.now()}.json`);
  let expectedChallenge = "";

  const TRACE_V1 = "11111111111111111111111111111111";
  const TRACE_V3 = "33333333333333333333333333333333";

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
        const derived = createHash("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        assert.equal(derived, expectedChallenge);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "at_v3",
            refresh_token: "rt_v3",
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
          items: [
            { id: "ag-chat", name: "GEA-Chat", slug: "gea-chat" },
            { id: "ag-v1", name: "ProductInnovationV1", slug: "product-innovation-v1" },
            { id: "ag-v2", name: "ProductInnovationV2", slug: "product-innovation-v2" },
            { id: "ag-v3", name: "ProductInnovationV3", slug: "product-innovation-v3" },
          ],
          next_cursor: null,
        }),
      );
      return;
    }
    if (url.pathname === "/api/v1/sessions") {
      const aid = url.searchParams.get("agent_id");
      const items =
        aid === "ag-v1"
          ? [{ id: "sess-v1", title: "无糖气泡茶 v1" }]
          : aid === "ag-v3"
            ? [{ id: "sess-v3", title: "无糖气泡茶 v3" }]
            : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items, next_cursor: null }));
      return;
    }
    if (url.pathname === "/api/v1/sessions/sess-v1/messages") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: "m1", run_id: "run-v1", role: "assistant" }] }));
      return;
    }
    if (url.pathname === "/api/v1/sessions/sess-v3/messages") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [{ id: "m3", run_id: "run-v3", role: "assistant" }] }));
      return;
    }
    if (url.pathname === "/api/v1/traces") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          items: [
            {
              traceId: TRACE_V1,
              runId: "run-v1",
              agentId: "ag-v1",
              startedAt: "2026-12-16T03:00:00.000Z",
              endedAt: "2026-12-16T03:00:12.000Z",
            },
            {
              traceId: TRACE_V3,
              runId: "run-v3",
              agentId: "ag-v3",
              startedAt: "2026-12-16T03:01:00.000Z",
              endedAt: "2026-12-16T03:01:18.000Z",
            },
          ],
          next_cursor: null,
        }),
      );
      return;
    }
    if (url.pathname === `/api/v1/traces/${TRACE_V1}/annotations`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          items: [
            {
              id: "a1-s",
              trace_id: TRACE_V1,
              span_id: null,
              key: "review-score",
              kind: null,
              value: 0,
              updated_at: "2026-12-16T03:05:00.000Z",
            },
            {
              id: "a1-f",
              trace_id: TRACE_V1,
              span_id: null,
              key: "review-feedback",
              kind: null,
              value: formatStructuredReviewValue({
                label: "fail",
                score: 0,
                tags: ["违背硬约束"],
                note: "实测 v1 超过 6.5 元价格红线",
              }),
              updated_at: "2026-12-16T03:05:01.000Z",
            },
          ],
          next_cursor: null,
        }),
      );
      return;
    }
    if (url.pathname === `/api/v1/traces/${TRACE_V3}/annotations`) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          items: [
            {
              id: "a3-s",
              trace_id: TRACE_V3,
              span_id: null,
              key: "review-score",
              kind: null,
              value: 1,
              updated_at: "2026-12-16T03:06:00.000Z",
            },
            {
              id: "a3-f",
              trace_id: TRACE_V3,
              span_id: null,
              key: "review-feedback",
              kind: null,
              value: formatStructuredReviewValue({
                label: "pass",
                score: 1,
                tags: [],
                note: "实测 v3 完整满足硬约束与三轴差异化",
              }),
              updated_at: "2026-12-16T03:06:01.000Z",
            },
          ],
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
    agentEnvironment: "preview",
    benchmarkCachePath: benchPath,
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

    const verRes = await fetch(`${bffBase}/api/agents/versions`, {
      headers: { cookie: sessCookie },
    });
    assert.equal(verRes.status, 200);
    const verJson = (await verRes.json()) as {
      found: boolean;
      defaultVersion: string;
      versions: Array<{ version: string; found: boolean; isFallback: boolean; agent: { id: string } }>;
    };
    assert.equal(verJson.found, true);
    assert.equal(verJson.defaultVersion, "v3");
    assert.deepEqual(
      verJson.versions.map((v) => ({ v: v.version, id: v.agent.id, fb: v.isFallback })),
      [
        { v: "v1", id: "ag-v1", fb: false },
        { v: "v2", id: "ag-v2", fb: false },
        { v: "v3", id: "ag-v3", fb: false },
      ],
    );

    const evoRes = await fetch(`${bffBase}/api/evolution`, {
      headers: { cookie: sessCookie },
    });
    assert.equal(evoRes.status, 200);
    const evoJson = (await evoRes.json()) as {
      source: string;
      heroCase: { caseId: string };
      versions: Array<{
        version: string;
        sessionCount: number;
        traceCount: number;
        annotationCount: number;
        avgScorePct: number | null;
        failCount: number;
        passCount: number;
      }>;
      diffs: { v1ToV2: { addedCount: number }; v2ToV3: { addedCount: number } };
    };
    assert.equal(evoJson.source, "gea-open-api-live");
    assert.equal(evoJson.heroCase.caseId, "zero-sugar-sparkling-tea");
    assert.ok(evoJson.diffs.v1ToV2.addedCount > 0);
    assert.ok(evoJson.diffs.v2ToV3.addedCount > 0);

    const v1Stats = evoJson.versions.find((v) => v.version === "v1")!;
    const v2Stats = evoJson.versions.find((v) => v.version === "v2")!;
    const v3Stats = evoJson.versions.find((v) => v.version === "v3")!;
    assert.equal(v1Stats.sessionCount, 1);
    assert.equal(v1Stats.traceCount, 1);
    assert.equal(v1Stats.avgScorePct, 0);
    assert.equal(v1Stats.failCount, 1);
    assert.equal(v2Stats.avgScorePct, null);
    assert.equal(v3Stats.sessionCount, 1);
    assert.equal(v3Stats.avgScorePct, 100);
    assert.equal(v3Stats.passCount, 1);

    const addRes = await fetch(`${bffBase}/api/benchmark/add`, {
      method: "POST",
      headers: {
        cookie: sessCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        traceId: TRACE_V3,
        runId: "run-v3",
        spanId: "3333333333333333",
        agentVersion: "v3",
        title: "V3 · ① 调研规划",
      }),
    });
    assert.equal(addRes.status, 201);
    const saved = JSON.parse(await readFile(benchPath, "utf8")) as Array<{
      traceId: string;
      spanId: string;
    }>;
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.spanId, "3333333333333333");

    const bmRes = await fetch(`${bffBase}/api/benchmarks`, {
      headers: { cookie: sessCookie },
    });
    assert.equal(bmRes.status, 200);
    const bmJson = (await bmRes.json()) as {
      source: string;
      milestones: Array<{ version: string; caseCount: number; judgeIds: string[] }>;
      cases: Array<{ caseKey: string; origin: string }>;
      liveAddedCases: Array<{ traceId: string }>;
    };
    assert.equal(bmJson.source, "gea-open-api-live");
    assert.deepEqual(
      bmJson.milestones.map((m) => ({ v: m.version, n: m.caseCount })),
      [
        { v: "v1", n: 1 },
        { v: "v2", n: 2 },
        { v: "v3", n: 3 },
      ],
    );
    assert.equal(bmJson.cases.length, 3);
    assert.equal(bmJson.liveAddedCases.length, 1);
    assert.equal(bmJson.liveAddedCases[0]?.traceId, TRACE_V3);
  } finally {
    await rm(benchPath, { force: true }).catch(() => undefined);
    await new Promise<void>((r) => bff.close(() => r()));
    await new Promise<void>((r) => mockGea.close(() => r()));
  }
});

test("local-trace-index resolves real gea-daemon OTLP JSONL traces by run_id and derives clean session titles", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "gea-trace-index-"));
  const traceId = "0f9400652b3477375287a93caadad6d8";
  const traceDir = join(tempRoot, "app-demo", ".gea", "traces", "v1", traceId);
  await mkdir(traceDir, { recursive: true });

  const otlpLine = JSON.stringify({
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "gea-agent-runtime" } }] },
        scopeSpans: [
          {
            scope: { name: "gea.agent-sdk" },
            spans: [
              {
                traceId,
                spanId: "9245b56c780ccb1a",
                name: "invoke_agent ProductInnovationV3",
                startTimeUnixNano: "1797393774239000000",
                endTimeUnixNano: "1797393892396000000",
                attributes: [
                  { key: "gea.agent.run.id", value: { stringValue: "b75adfd8-6dac-45f2-a265-813c9144e533" } },
                  { key: "gen_ai.conversation.id", value: { stringValue: "b75adfd8-6dac-45f2-a265-813c9144e533" } },
                  { key: "gen_ai.agent.name", value: { stringValue: "ProductInnovationV3" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  await writeFile(join(traceDir, "001.jsonl"), `${otlpLine}\n`, "utf8");
  clearLocalTraceIndexCache();

  try {
    const hits = await findLocalTracesByRunId("b75adfd8-6dac-45f2-a265-813c9144e533", [tempRoot]);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.traceId, traceId);
    assert.equal(hits[0]?.spanCount, 1);
    assert.equal(hits[0]?.agentNames[0], "ProductInnovationV3");

    const full = await readLocalOtlpTraceFull(traceId, [tempRoot]);
    assert.ok(full);
    const parsed = parseFullOtlpTrace(full);
    assert.equal(parsed.summary.traceId, traceId);
    assert.equal(parsed.summary.spanCount, 1);

    const title = deriveSessionTitleFromMessages([
      {
        role: "user",
        parts: [
          {
            type: "text",
            text: "请基于以下真实新品立项需求，完成完整 5 步调研：\n- 品类：无糖气泡茶（茶基风味为主）\n- 目标人群：22-35岁一线及新一线都市白领",
          },
        ],
      },
    ]);
    assert.equal(title, "无糖气泡茶 · 22-35岁一线及新一线都市白领");
  } finally {
    clearLocalTraceIndexCache();
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
