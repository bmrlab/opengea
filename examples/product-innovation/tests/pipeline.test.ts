import test from "node:test";
import assert from "node:assert/strict";
import {
  loadBenchmarkSuite,
  loadFrozenSnapshot,
  runLocalPipeline,
} from "../lib/pipeline.ts";
import {
  innovationTraceSchema,
  PIPELINE_STEPS,
} from "../lib/schema.ts";
import { readRubric } from "../eval/lib/storage.ts";
import { evaluateTraceAgainstRubric } from "../eval/lib/judge.ts";
import { getInstructions } from "../instructions.ts";

test("5-step pipeline executes against frozen research snapshot and produces OTLP-valid Trace", async () => {
  const suite = await loadBenchmarkSuite();
  const rtdCase = suite.cases.find((c) => c.caseId === "rtd-oolong-tea");
  assert.ok(rtdCase, "rtd-oolong-tea benchmark case should exist");

  const snapshot = await loadFrozenSnapshot(rtdCase.snapshotId);
  assert.ok(snapshot.evidenceCards.length >= 3);

  const traceV1 = await runLocalPipeline({ benchCase: rtdCase, version: "v1" });
  const traceV2 = await runLocalPipeline({ benchCase: rtdCase, version: "v2" });

  // Schema conformance + OTLP 32-hex traceId & 16-hex spanIds
  assert.doesNotThrow(() => innovationTraceSchema.parse(traceV1));
  assert.doesNotThrow(() => innovationTraceSchema.parse(traceV2));
  assert.match(traceV1.traceId, /^[0-9a-f]{32}$/u);
  assert.match(traceV2.traceId, /^[0-9a-f]{32}$/u);
  assert.notEqual(traceV1.traceId, traceV2.traceId);

  for (const stepKey of PIPELINE_STEPS) {
    assert.match(traceV2.steps[stepKey].spanId, /^[0-9a-f]{16}$/u);
    assert.equal(traceV2.steps[stepKey].status, "ok");
  }

  // Frozen snapshot mode verified
  assert.equal(traceV2.steps.desk_research.output.mode, "frozen_snapshot");
  assert.equal(traceV2.steps.desk_research.output.snapshotId, "rtd-oolong-tea");
  assert.equal(traceV2.steps.generate_concepts.output.concepts.length, 3);

  // Authentic v1 flaw vs v2 fix verified by rubric judge
  const rubric = await readRubric();
  const evalV1 = evaluateTraceAgainstRubric(traceV1, rtdCase, rubric);
  const evalV2 = evaluateTraceAgainstRubric(traceV2, rtdCase, rubric);

  assert.equal(evalV1.passed, false);
  assert.ok(evalV1.detectedFailureTags.includes("missing_constraint"));
  assert.ok(evalV1.detectedFailureTags.includes("weak_critique"));

  assert.equal(evalV2.passed, true);
  assert.deepEqual(evalV2.detectedFailureTags, []);
});

test("instructions v1, v2, and v3 evolve across real GEA tools with zero legacy pseudo-tools", () => {
  const v1 = getInstructions("v1");
  const v2 = getInstructions("v2");
  const v3 = getInstructions("v3");
  assert.notEqual(v1, v2);
  assert.notEqual(v2, v3);
  assert.ok(v1.includes("webSearch"));
  assert.ok(v2.includes("webSearch"));
  assert.ok(v2.includes("food-compliance-redlines"));
  assert.ok(v3.includes("cvs-channel-benchmarks"));
  assert.ok(v3.includes("bash"));
  assert.ok(!v1.includes("案头检索") && !v2.includes("案头检索") && !v3.includes("案头检索"));
});
