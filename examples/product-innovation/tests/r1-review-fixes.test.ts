import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createStudioServer, EXAMPLE_DIR } from "../app/server.ts";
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
