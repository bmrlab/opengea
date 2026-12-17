import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { AddressInfo } from "node:net";
import {
  createStudioServer,
  EXAMPLE_DIR,
  GEA_OAUTH_SCOPE_STRING,
} from "../app/server.ts";

const execFileAsync = promisify(execFile);
import { compareBenchmarkRuns } from "../eval/compare-runs.ts";
import { normalizeGeaAnnotatedTraces } from "../eval/pull-annotations.ts";
import {
  executeBenchmarkRun,
  parseBenchmarkCliArgs,
} from "../eval/run-benchmark.ts";
import type { BenchmarkRunReport } from "../eval/lib/types.ts";
import {
  BENCHMARK_JUDGES_CATALOG,
  loadDiskBenchmarkVersions,
} from "../lib/benchmark-evolution.ts";
import type { GeaAnnotatedTrace } from "../lib/gea-client.ts";
import {
  buildStructuredAnnotationBodies,
  formatStructuredReviewValue,
} from "../lib/structured-annotation.ts";

// F2: Structured annotation import round-trip (whole-turn + tool-span fail)
test("F2: normalizeGeaAnnotatedTraces round-trips UI structured whole-turn and tool-span fail annotations", () => {
  const wholeTurnBodies = buildStructuredAnnotationBodies(
    {
      label: "fail",
      score: 0,
      tags: ["违背硬约束", "证据不足/编造"],
      note: "必须守住 6.5 元价格上限并附真实 URL",
    },
    { kind: "message" },
  );
  const toolStepBodies = buildStructuredAnnotationBodies(
    {
      label: "needs_improvement",
      score: 0.5,
      tags: ["工具调用偏差"],
      note: "检索词缺少便利店价格带约束",
    },
    { kind: "tool", spanId: "00000000000000ab", toolName: "webSearch" },
  );

  const exported: GeaAnnotatedTrace[] = [
    {
      trace_id: "00000000000000000000000000000011",
      workspace_id: "00000000-0000-4000-8000-000000000000",
      agent_id: null,
      origin: "live",
      name: "invoke_agent ProductInnovationV1",
      started_at: "2026-12-17T00:00:00.000Z",
      ended_at: "2026-12-17T00:00:05.000Z",
      annotated_at: "2026-12-17T00:00:06.000Z",
      executions: [
        {
          source: "run",
          run_id: "00000000-0000-4000-8000-000000000011",
          agent_key: "product-innovation-v1",
          agent_id: null,
          version_id: null,
          version_number: 1,
          status: "completed",
          case_id: "zero-sugar-sparkling-tea",
          judge_id: null,
        },
      ],
      annotations: wholeTurnBodies.map((b, i) => ({
        id: `wt-${i}`,
        key: b.key,
        kind: null,
        value: b.value,
        span_id: b.span_id ?? null,
        artifact_id: null,
        span_name: null,
        author: { id: null, name: "Reviewer A" },
        created_at: "2026-12-17T00:00:06.000Z",
        updated_at: "2026-12-17T00:00:06.000Z",
      })),
    },
    {
      trace_id: "00000000000000000000000000000022",
      workspace_id: "00000000-0000-4000-8000-000000000000",
      agent_id: null,
      origin: "live",
      name: "invoke_agent ProductInnovationV1",
      started_at: "2026-12-17T00:01:00.000Z",
      ended_at: "2026-12-17T00:01:05.000Z",
      annotated_at: "2026-12-17T00:01:06.000Z",
      executions: [
        {
          source: "run",
          run_id: "00000000-0000-4000-8000-000000000022",
          agent_key: "product-innovation-v1",
          agent_id: null,
          version_id: null,
          version_number: 1,
          status: "completed",
          case_id: "low-sugar-electrolyte",
          judge_id: null,
        },
      ],
      annotations: toolStepBodies.map((b, i) => ({
        id: `ts-${i}`,
        key: b.key,
        kind: null,
        value: b.value,
        span_id: b.span_id ?? null,
        artifact_id: null,
        span_name: "tool:webSearch",
        author: { id: null, name: "Reviewer B" },
        created_at: "2026-12-17T00:01:06.000Z",
        updated_at: "2026-12-17T00:01:06.000Z",
      })),
    },
  ];

  const records = normalizeGeaAnnotatedTraces(exported);
  assert.equal(records.length, 2);

  const whole = records[0]!;
  assert.equal(whole.verdict, "fail");
  assert.equal(whole.score, 0);
  assert.equal(whole.targetScope, "trace");
  assert.deepEqual(whole.failureTags, [
    "missing_constraint",
    "hallucinated_source",
  ]);
  assert.ok(whole.correction.includes("必须守住 6.5 元价格上限"));

  const spanRec = records[1]!;
  assert.equal(spanRec.verdict, "fail");
  assert.equal(spanRec.score, 0.5);
  assert.equal(spanRec.targetScope, "step");
  assert.equal(spanRec.spanId, "00000000000000ab");
  assert.equal(spanRec.targetId, "webSearch");
  assert.deepEqual(spanRec.failureTags, ["weak_critique"]);
  assert.ok(spanRec.correction.includes("检索词缺少便利店价格带约束"));

  // Legacy format still works
  const legacy = normalizeGeaAnnotatedTraces([
    {
      trace_id: "00000000000000000000000000000033",
      workspace_id: "00000000-0000-4000-8000-000000000000",
      agent_id: null,
      origin: "live",
      name: "invoke_agent ProductInnovationV1",
      started_at: "2026-12-17T00:02:00.000Z",
      ended_at: "2026-12-17T00:02:05.000Z",
      annotated_at: "2026-12-17T00:02:06.000Z",
      executions: [],
      annotations: [
        {
          id: "l-1",
          key: "trace-pass",
          kind: null,
          value: false,
          span_id: null,
          artifact_id: null,
          span_name: null,
          author: { id: null, name: "Legacy" },
          created_at: "2026-12-17T00:02:06.000Z",
          updated_at: "2026-12-17T00:02:06.000Z",
        },
        {
          id: "l-2",
          key: "trace-failure-modes",
          kind: null,
          value: "generic_insight",
          span_id: null,
          artifact_id: null,
          span_name: null,
          author: { id: null, name: "Legacy" },
          created_at: "2026-12-17T00:02:06.000Z",
          updated_at: "2026-12-17T00:02:06.000Z",
        },
      ],
    },
  ]);
  assert.equal(legacy[0]?.verdict, "fail");
  assert.deepEqual(legacy[0]?.failureTags, ["generic_insight"]);
  assert.ok(
    formatStructuredReviewValue({
      label: "fail",
      score: 0,
      tags: ["违背硬约束"],
      note: "check",
    }).includes("label=fail"),
  );
});

// F3: compare-runs.ts fails closed on disjoint or mismatched case sets
test("F3: compareBenchmarkRuns fails closed when runs have empty overlap or mismatched case sets", () => {
  const makeRun = (
    version: "v1" | "v2",
    caseIds: string[],
    passed: boolean,
  ): BenchmarkRunReport => ({
    runId: `run-${version}`,
    suiteId: "suite",
    agentVersion: version,
    rubricVersion: "1.0",
    judgeMode: "local_rubric",
    executedAt: "2026-12-17T00:00:00.000Z",
    summary: {
      totalCases: caseIds.length,
      passedCases: passed ? caseIds.length : 0,
      failedCases: passed ? 0 : caseIds.length,
      passRate: passed ? 1 : 0,
      avgWeightedScore: passed ? 1 : 0,
      avgDurationMs: 100,
      avgTotalTokens: 1000,
      dimensionAverages: {},
    },
    cases: caseIds.map((caseId) => ({
      caseId,
      title: caseId,
      traceId: `trace-${caseId}`,
      agentVersion: version,
      passed,
      gatingPassed: passed,
      weightedScore: passed ? 1 : 0,
      gatingFailures: passed ? [] : ["hard_constraint_adherence"],
      detectedFailureTags: [],
      recommendedConceptId: "c1",
      recommendedConceptName: "Concept 1",
      durationMs: 100,
      totalTokens: 1000,
      dimensions: [],
    })),
    traces: [],
  });

  // Disjoint sets -> empty overlap -> must fail closed and NOT report +100% delta
  const disjoint = compareBenchmarkRuns(
    makeRun("v1", ["case-a"], false),
    makeRun("v2", ["case-b"], true),
  );
  assert.equal(disjoint.summary.totalCases, 0);
  assert.equal(disjoint.summary.passRateDelta, 0);
  assert.equal(disjoint.summary.zeroRegressionGatePassed, false);

  // Partial overlap (mismatched case sets) -> must fail closed
  const partial = compareBenchmarkRuns(
    makeRun("v1", ["case-a", "case-b"], true),
    makeRun("v2", ["case-a"], true),
  );
  assert.equal(partial.summary.totalCases, 1);
  assert.equal(partial.summary.zeroRegressionGatePassed, false);

  // Matching sets with zero regressions -> passes
  const matched = compareBenchmarkRuns(
    makeRun("v1", ["case-a"], false),
    makeRun("v2", ["case-a"], true),
  );
  assert.equal(matched.summary.totalCases, 1);
  assert.equal(matched.summary.passRateDelta, 1);
  assert.equal(matched.summary.zeroRegressionGatePassed, true);

  // Duplicate caseIds in baseline [a, a, b] vs candidate [a, c] -> must fail closed
  const dupMismatch = compareBenchmarkRuns(
    makeRun("v1", ["case-a", "case-a", "case-b"], true),
    makeRun("v2", ["case-a", "case-c"], true),
  );
  assert.equal(dupMismatch.summary.zeroRegressionGatePassed, false);

  // Duplicate caseIds even when unique sets match -> must fail closed
  const dupSameSet = compareBenchmarkRuns(
    makeRun("v1", ["case-a", "case-a"], true),
    makeRun("v2", ["case-a"], true),
  );
  assert.equal(dupSameSet.summary.zeroRegressionGatePassed, false);
});

test("F3 CLI: compare-runs exits non-zero for duplicate/mismatched baseline [a, a, b] vs candidate [a, c]", async () => {
  const makeRun = (
    version: "v1" | "v2",
    caseIds: string[],
  ): BenchmarkRunReport => ({
    runId: `run-${version}`,
    suiteId: "suite",
    agentVersion: version,
    rubricVersion: "1.0",
    judgeMode: "local_rubric",
    executedAt: "2026-12-17T00:00:00.000Z",
    summary: {
      totalCases: caseIds.length,
      passedCases: caseIds.length,
      failedCases: 0,
      passRate: 1,
      avgWeightedScore: 1,
      avgDurationMs: 100,
      avgTotalTokens: 1000,
      dimensionAverages: {},
    },
    cases: caseIds.map((caseId) => ({
      caseId,
      title: caseId,
      traceId: `trace-${caseId}`,
      agentVersion: version,
      passed: true,
      gatingPassed: true,
      weightedScore: 1,
      gatingFailures: [],
      detectedFailureTags: [],
      recommendedConceptId: "c1",
      recommendedConceptName: "Concept 1",
      durationMs: 100,
      totalTokens: 1000,
      dimensions: [],
    })),
    traces: [],
  });

  const tmpDir = await mkdtemp(join(tmpdir(), "gea-compare-dup-"));
  try {
    const basePath = join(tmpDir, "baseline.json");
    const candPath = join(tmpDir, "candidate.json");
    await writeFile(basePath, JSON.stringify(makeRun("v1", ["a", "a", "b"])), "utf8");
    await writeFile(candPath, JSON.stringify(makeRun("v2", ["a", "c"])), "utf8");

    let exitCode = 0;
    try {
      await execFileAsync(
        process.execPath,
        [
          "--experimental-strip-types",
          resolve(EXAMPLE_DIR, "eval/compare-runs.ts"),
          "--baseline",
          basePath,
          "--candidate",
          candPath,
        ],
        { cwd: EXAMPLE_DIR },
      );
    } catch (err) {
      exitCode = (err as { code?: number }).code ?? 1;
    }
    assert.notEqual(
      exitCode,
      0,
      "compare-runs CLI must exit non-zero when baseline [a, a, b] vs candidate [a, c] fails zero-regression gate",
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// F4: run-benchmark.ts supports v1/v2/v3 and rejects unknown versions loudly
test("F4: run-benchmark CLI supports v3 and throws loudly on unknown versions", async () => {
  assert.equal(parseBenchmarkCliArgs(["--version", "v3"]).version, "v3");
  assert.throws(
    () => parseBenchmarkCliArgs(["--version", "v99"]),
    /Unsupported --version/u,
  );
  assert.throws(
    () => parseBenchmarkCliArgs(["--version"]),
    /Unsupported --version/u,
  );

  const tmpDir = await mkdtemp(join(tmpdir(), "gea-bench-v3-"));
  try {
    const outPath = join(tmpDir, "v3.json");
    const report = await executeBenchmarkRun({
      version: "v3",
      outputPath: outPath,
      caseIds: ["rtd-oolong-tea", "low-sugar-electrolyte"],
      baseDir: EXAMPLE_DIR,
    });
    assert.equal(report.agentVersion, "v3");
    assert.equal(report.summary.totalCases, 2);
    assert.equal(report.summary.passedCases, 2);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// F8: benchmark-evolution static metadata matches disk benchmarks/v1..v3
test("F8: benchmark-evolution catalog & milestones match actual disk v1/v2/v3 judges", () => {
  const ev = BENCHMARK_JUDGES_CATALOG.find((j) => j.id === "evidence-citation");
  assert.equal(ev?.introducedIn, "v1");
  const disk = loadDiskBenchmarkVersions(EXAMPLE_DIR);
  const v1 = disk.find((d) => d.version === "v1");
  assert.deepEqual(v1?.judgeIds, ["basic-structure", "evidence-citation"]);
  assert.ok(v1?.subtitle.includes("2 项"));
});

// F9: GET /api/benchmarks hides liveAddedCases when signed out
test("F9: GET /api/benchmarks serves static benchmarks publicly but hides liveAddedCases when unauthenticated", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "gea-bm-auth-"));
  const cachePath = join(tmpDir, "benchmark-cases.json");
  await writeFile(
    cachePath,
    JSON.stringify([
      {
        id: "bm_private_1",
        traceId: "00000000000000000000000000000099",
        runId: "run-private",
        spanId: null,
        agentVersion: "v3",
        title: "Sensitive user prompt",
        input: "confidential brief",
        output: "confidential output",
        addedAt: "2026-12-17T00:00:00.000Z",
        workspace: "ws-alpha",
        userId: "user-alpha",
      },
    ]),
    "utf8",
  );

  const { server } = createStudioServer({
    geaBaseUrl: "http://127.0.0.1:9999",
    agentsApiUrl: "http://127.0.0.1:9999",
    oauthClientId: "test",
    oauthClientSecret: "test",
    oauthRedirectUri: "http://127.0.0.1:4321/api/auth/callback",
    workspace: "ws-alpha",
    agentSlug: "product-innovation",
    agentEnvironment: "preview",
    benchmarkCachePath: cachePath,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const res = await fetch(`${base}/api/benchmarks`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      milestones: unknown[];
      liveAddedCases: unknown[];
    };
    assert.equal(json.milestones.length, 3);
    assert.deepEqual(
      json.liveAddedCases,
      [],
      "Unauthenticated GET /api/benchmarks must NOT expose cached liveAddedCases",
    );
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// Helper to sign in a mock GEA OAuth user against createStudioServer
async function startAuthenticatedBenchBff(opts: {
  userId: string;
  workspace: string;
  cachePath: string;
}) {
  const clientId = "cid_bench_test";
  const clientSecret = "csec_bench_test";
  let expectedChallenge = "";

  const mockGea = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      const origin = `http://${req.headers.host}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
          token_endpoint: `${origin}/api/auth/oauth2/token`,
          userinfo_endpoint: `${origin}/api/auth/oauth2/userinfo`,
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
            access_token: "at_bench",
            refresh_token: "rt_bench",
            expires_in: 3600,
            scope: GEA_OAUTH_SCOPE_STRING,
            workspace: { slug: opts.workspace },
          }),
        );
      });
      return;
    }
    if (url.pathname === "/api/auth/oauth2/userinfo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sub: opts.userId, name: "Bench Tester" }));
      return;
    }
    if (url.pathname === "/api/v1/agents") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ items: [], next_cursor: null }));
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
    oauthRedirectUri: "http://127.0.0.1:4321/api/auth/callback",
    workspace: opts.workspace,
    agentSlug: "product-innovation",
    agentEnvironment: "preview",
    benchmarkCachePath: opts.cachePath,
  });
  await new Promise<void>((r) => bff.listen(0, "127.0.0.1", r));
  const bffBase = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;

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

  return {
    bffBase,
    sessCookie,
    close: async () => {
      await new Promise<void>((r) => bff.close(() => r()));
      await new Promise<void>((r) => mockGea.close(() => r()));
    },
  };
}

// F9 strict: authenticated GET /api/benchmarks requires explicit (userId, workspace) match
test("F9 strict: authenticated GET /api/benchmarks excludes ownerless, partial-owner, other-user, and other-workspace entries", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "gea-bm-strict-f9-"));
  const cachePath = join(tmpDir, "benchmark-cases.json");
  await writeFile(
    cachePath,
    JSON.stringify([
      {
        id: "bm_ownerless",
        traceId: "00000000000000000000000000000001",
        runId: "run-1",
        spanId: null,
        agentVersion: "v3",
        title: "Ownerless",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
      },
      {
        id: "bm_missing_workspace",
        traceId: "00000000000000000000000000000002",
        runId: "run-2",
        spanId: null,
        agentVersion: "v3",
        title: "Missing workspace",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
        userId: "user-alpha",
        workspace: null,
      },
      {
        id: "bm_missing_user",
        traceId: "00000000000000000000000000000003",
        runId: "run-3",
        spanId: null,
        agentVersion: "v3",
        title: "Missing user",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
        userId: null,
        workspace: "ws-alpha",
      },
      {
        id: "bm_other_user",
        traceId: "00000000000000000000000000000004",
        runId: "run-4",
        spanId: null,
        agentVersion: "v3",
        title: "Other user",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
        userId: "user-beta",
        workspace: "ws-alpha",
      },
      {
        id: "bm_other_workspace",
        traceId: "00000000000000000000000000000005",
        runId: "run-5",
        spanId: null,
        agentVersion: "v3",
        title: "Other workspace",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
        userId: "user-alpha",
        workspace: "ws-beta",
      },
      {
        id: "bm_exact_match",
        traceId: "00000000000000000000000000000006",
        runId: "run-6",
        spanId: null,
        agentVersion: "v3",
        title: "Exact match",
        input: "x",
        output: "y",
        addedAt: "2026-12-17T00:00:00.000Z",
        userId: "user-alpha",
        workspace: "ws-alpha",
      },
    ]),
    "utf8",
  );

  const env = await startAuthenticatedBenchBff({
    userId: "user-alpha",
    workspace: "ws-alpha",
    cachePath,
  });
  try {
    const res = await fetch(`${env.bffBase}/api/benchmarks`, {
      headers: { cookie: env.sessCookie },
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      liveAddedCases: Array<{ id: string }>;
    };
    assert.deepEqual(
      json.liveAddedCases.map((c) => c.id),
      ["bm_exact_match"],
      "Only entries with explicit matching userId AND workspace must be returned",
    );
  } finally {
    await env.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});

// F5: POST /api/benchmark/add is idempotent per (userId, workspace, version, runId/traceId, spanId)
test("F5: double POST /api/benchmark/add is idempotent and persists only 1 entry", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "gea-bm-idemp-f5-"));
  const cachePath = join(tmpDir, "benchmark-cases.json");
  const env = await startAuthenticatedBenchBff({
    userId: "user-alpha",
    workspace: "ws-alpha",
    cachePath,
  });

  try {
    const payload = {
      traceId: "00000000000000000000000000000077",
      runId: "run-idempotent-1",
      spanId: "0000000000000077",
      agentVersion: "v3",
      title: "V3 · 整轮回复",
      input: "brief",
      output: "proposal",
    };

    const firstRes = await fetch(`${env.bffBase}/api/benchmark/add`, {
      method: "POST",
      headers: {
        cookie: env.sessCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    assert.equal(firstRes.status, 201);
    const firstJson = (await firstRes.json()) as {
      added: boolean;
      alreadyExists: boolean;
      entry: { id: string };
    };
    assert.equal(firstJson.added, true);
    assert.equal(firstJson.alreadyExists, false);

    const secondRes = await fetch(`${env.bffBase}/api/benchmark/add`, {
      method: "POST",
      headers: {
        cookie: env.sessCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    assert.equal(secondRes.status, 200);
    const secondJson = (await secondRes.json()) as {
      added: boolean;
      alreadyExists: boolean;
      entry: { id: string };
    };
    assert.equal(secondJson.added, false);
    assert.equal(secondJson.alreadyExists, true);
    assert.equal(secondJson.entry.id, firstJson.entry.id);

    const persisted = JSON.parse(await readFile(cachePath, "utf8")) as unknown[];
    assert.equal(persisted.length, 1, "Double POST must persist only 1 entry");

    const listRes = await fetch(`${env.bffBase}/api/benchmarks`, {
      headers: { cookie: env.sessCookie },
    });
    const listJson = (await listRes.json()) as {
      liveAddedCases: Array<{ id: string }>;
    };
    assert.deepEqual(
      listJson.liveAddedCases.map((c) => c.id),
      [firstJson.entry.id],
    );
  } finally {
    await env.close();
    await rm(tmpDir, { recursive: true, force: true });
  }
});
