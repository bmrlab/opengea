import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EXAMPLE_ROOT } from "../lib/pipeline.ts";
import { pullAndClusterAnnotations } from "../eval/pull-annotations.ts";
import { runJudgeCalibration } from "../eval/calibrate-judge.ts";
import { executeBenchmarkRun } from "../eval/run-benchmark.ts";
import { compareBenchmarkRuns } from "../eval/compare-runs.ts";
import { runRsiIteration } from "../eval/rsi-iterate.ts";

test("full closed loop (pull -> calibrate -> benchmark -> compare -> RSI) passes zero-regression gate", async () => {
  const workDir = await mkdtemp(join(tmpdir(), "gea-pi-closed-loop-"));
  try {
    const tempRubricPath = join(workDir, "rubric.json");
    await copyFile(resolve(EXAMPLE_ROOT, "eval/rubric.json"), tempRubricPath);

    // 1. Pull annotations & cluster failure modes
    const pulled = await pullAndClusterAnnotations({
      source: "local",
      rubricPath: tempRubricPath,
      updateRubricFile: true,
    });
    assert.ok(pulled.annotations.length >= 5);
    assert.ok(
      pulled.clusters.some((c) => c.failureTag === "missing_constraint"),
      "should cluster missing_constraint",
    );
    assert.ok(
      pulled.clusters.some((c) => c.failureTag === "homogenized_concept"),
      "should cluster homogenized_concept",
    );

    // 2. Calibrate Judge <-> Human before trusting automation
    const calibration = await runJudgeCalibration({
      rubricPath: tempRubricPath,
    });
    assert.equal(calibration.calibrated, true);
    assert.ok(calibration.agreement >= 0.85);
    assert.ok(calibration.precision >= 0.8);
    assert.ok(calibration.recall >= 0.8);

    // 3. Benchmark v1 vs v2 on frozen snapshots
    const v1 = await executeBenchmarkRun({
      version: "v1",
      rubricPath: tempRubricPath,
      outputPath: join(workDir, "v1.json"),
    });
    const v2 = await executeBenchmarkRun({
      version: "v2",
      rubricPath: tempRubricPath,
      outputPath: join(workDir, "v2.json"),
    });

    assert.equal(v1.summary.totalCases, 6);
    assert.equal(v2.summary.totalCases, 6);
    assert.ok(v2.summary.passRate > v1.summary.passRate);

    // 4. Compare runs & verify zero regressions
    const comparison = compareBenchmarkRuns(v1, v2);
    assert.equal(comparison.summary.regressedCount, 0);
    assert.equal(comparison.summary.zeroRegressionGatePassed, true);
    assert.equal(comparison.summary.improvedCount, 4);
    assert.equal(comparison.summary.bothPassedCount, 2);

    // 5. Verify zero-regression gate FAILS if a passing case regresses
    const regressedCandidate = structuredClone(v2);
    const anchor = regressedCandidate.cases.find(
      (c) => c.caseId === "low-sugar-electrolyte",
    );
    assert.ok(anchor);
    anchor.passed = false;
    anchor.detectedFailureTags = ["missing_constraint"];
    const regressedDiff = compareBenchmarkRuns(v1, regressedCandidate);
    assert.equal(regressedDiff.summary.regressedCount, 1);
    assert.equal(regressedDiff.summary.zeroRegressionGatePassed, false);

    // 6. Full RSI iteration workflow
    const rsi = await runRsiIteration({
      source: "local",
      rubricPath: tempRubricPath,
      outDir: join(workDir, "rsi"),
    });
    assert.equal(rsi.shipGatePassed, true);
    assert.ok(rsi.promotedBadCases.length >= 3);
    assert.equal(rsi.comparison.summary.regressedCount, 0);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
