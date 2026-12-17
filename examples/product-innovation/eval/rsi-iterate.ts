import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { instructionsV1, instructionsV2 } from "../instructions.ts";
import {
  EXAMPLE_ROOT,
  loadBenchmarkSuite,
  type BenchmarkCase,
} from "../lib/pipeline.ts";
import { runJudgeCalibration } from "./calibrate-judge.ts";
import { compareBenchmarkRuns } from "./compare-runs.ts";
import { pullAndClusterAnnotations } from "./pull-annotations.ts";
import { executeBenchmarkRun } from "./run-benchmark.ts";
import { formatComparisonReport } from "./lib/report.ts";
import { writeJsonFile } from "./lib/storage.ts";
import type { FailureClusterSummary, RunComparisonReport } from "./lib/types.ts";

export type RsiIterationReport = {
  executedAt: string;
  annotationsPulled: number;
  failureClusters: FailureClusterSummary[];
  judgeCalibration: {
    calibrated: boolean;
    agreement: number;
    precision: number;
    recall: number;
  };
  promotedBadCases: Array<{
    caseId: string;
    traceId: string;
    failureTags: string[];
    alreadyInSuite: boolean;
  }>;
  promptPatchSummary: {
    fromVersion: "v1";
    toVersion: "v2";
    addressedFailureModes: string[];
    patchFile: string;
  };
  comparison: RunComparisonReport;
  shipGatePassed: boolean;
};

function buildUnifiedPromptPatch(clusters: FailureClusterSummary[]): string {
  const header = [
    "--- a/instructions.ts (v1 baseline)",
    "+++ b/instructions.ts (v2 RSI candidate)",
    `@@ Targeted failure modes: ${clusters.map((c) => `${c.failureTag}(${c.count}x)`).join(", ")} @@`,
  ];
  const oldLines = instructionsV1.split("\n").map((l) => `- ${l}`);
  const newLines = instructionsV2.split("\n").map((l) => `+ ${l}`);
  return [...header, ...oldLines, ...newLines].join("\n") + "\n";
}

/**
 * End-to-end RSI (Recursive Self-Improvement) Iteration Workflow:
 * 1. Pull human annotations & cluster failure modes -> update executable rubric.
 * 2. Run Judge <-> Human calibration gate before trusting automated scoring.
 * 3. Promote annotated bad cases into the regression benchmark snapshot.
 * 4. Generate a targeted Prompt/Skill patch diff addressing the top failure clusters.
 * 5. Re-run baseline (v1) vs candidate (v2) and enforce the zero-regression ship gate.
 */
export async function runRsiIteration(options: {
  baseDir?: string;
  annotationsPath?: string;
  rubricPath?: string;
  outDir?: string;
  source?: "auto" | "local" | "gea";
} = {}): Promise<RsiIterationReport> {
  const baseDir = options.baseDir ?? EXAMPLE_ROOT;
  const outDir = options.outDir ?? resolve(baseDir, "eval/runs/rsi");
  await mkdir(outDir, { recursive: true });

  const generatedRubricPath = resolve(outDir, "rubric.json");

  // 1. Pull annotations & cluster failure modes (writes generated rubric under gitignored outDir)
  const pulled = await pullAndClusterAnnotations({
    source: options.source ?? "local",
    annotationsPath: options.annotationsPath,
    rubricPath: options.rubricPath,
    rubricOutPath: generatedRubricPath,
    updateRubricFile: true,
    baseDir,
  });

  // 2. Calibrate Judge against Human labels
  const calibration = await runJudgeCalibration({
    baseDir,
    annotationsPath: options.annotationsPath,
    rubricPath: generatedRubricPath,
  });

  // 3. Promote bad-case annotations into the regression benchmark suite snapshot
  const suite = await loadBenchmarkSuite(resolve(baseDir, "eval/benchmark.json"));
  const existingIds = new Set(suite.cases.map((c) => c.caseId));
  const promotedBadCases: RsiIterationReport["promotedBadCases"] = [];
  const promotedCasesList: BenchmarkCase[] = suite.cases.map((c) => ({ ...c }));

  const seenTraces = new Set<string>();
  for (const ann of pulled.annotations) {
    if (ann.verdict !== "fail" && ann.failureTags.length === 0) continue;
    if (seenTraces.has(ann.traceId)) continue;
    seenTraces.add(ann.traceId);

    const caseId = ann.caseId ?? `annotated-${ann.traceId.slice(0, 8)}`;
    const alreadyInSuite = existingIds.has(caseId);
    promotedBadCases.push({
      caseId,
      traceId: ann.traceId,
      failureTags: ann.failureTags,
      alreadyInSuite,
    });

    const targetCase = promotedCasesList.find((c) => c.caseId === caseId);
    if (targetCase) {
      targetCase.promotedFromAnnotation = {
        traceId: ann.traceId,
        failureTags: ann.failureTags,
        promotedAt: new Date().toISOString(),
      };
    }
  }

  const promotedBenchmarkPath = resolve(outDir, "benchmark-promoted.json");
  await writeJsonFile(promotedBenchmarkPath, {
    ...suite,
    suiteId: `${suite.suiteId}-rsi-regression`,
    cases: promotedCasesList,
  });

  // 4. Generate targeted Prompt/Skill patch candidate diff
  const patchFile = resolve(outDir, "prompt-v1-to-v2.diff");
  await mkdir(dirname(patchFile), { recursive: true });
  await writeFile(patchFile, buildUnifiedPromptPatch(pulled.clusters), "utf8");

  // 5. Re-run benchmark (v1 baseline vs v2 candidate) & verify zero regressions
  const baselineRun = await executeBenchmarkRun({
    version: "v1",
    benchmarkPath: promotedBenchmarkPath,
    rubricPath: generatedRubricPath,
    outputPath: resolve(outDir, "v1-baseline.json"),
    baseDir,
  });
  const candidateRun = await executeBenchmarkRun({
    version: "v2",
    benchmarkPath: promotedBenchmarkPath,
    rubricPath: generatedRubricPath,
    outputPath: resolve(outDir, "v2-candidate.json"),
    baseDir,
  });
  const comparison = compareBenchmarkRuns(baselineRun, candidateRun);

  const shipGatePassed =
    calibration.calibrated &&
    comparison.summary.zeroRegressionGatePassed &&
    comparison.summary.improvedCount > 0;

  const report: RsiIterationReport = {
    executedAt: new Date().toISOString(),
    annotationsPulled: pulled.annotations.length,
    failureClusters: pulled.clusters,
    judgeCalibration: {
      calibrated: calibration.calibrated,
      agreement: calibration.agreement,
      precision: calibration.precision,
      recall: calibration.recall,
    },
    promotedBadCases,
    promptPatchSummary: {
      fromVersion: "v1",
      toVersion: "v2",
      addressedFailureModes: pulled.clusters.map((c) => c.failureTag),
      patchFile: relative(baseDir, patchFile),
    },
    comparison,
    shipGatePassed,
  };

  await writeJsonFile(resolve(outDir, "rsi-report.json"), report);
  return report;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  let source: "auto" | "local" | "gea" = "local";
  let rubricPath: string | undefined;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--source" && argv[i + 1]) {
      const next = argv[++i];
      if (next === "local" || next === "gea" || next === "auto") source = next;
    } else if (argv[i] === "--rubric" && argv[i + 1]) {
      rubricPath = resolve(argv[++i]);
    }
  }
  const report = await runRsiIteration({ source, rubricPath });
  console.log("\n=== RSI (Recursive Self-Improvement) Iteration Report ===");
  console.log(
    `1. Annotations pulled: ${report.annotationsPulled} | Failure clusters: ${report.failureClusters.map((c) => `${c.failureTag}(${c.count})`).join(", ")}`,
  );
  console.log(
    `2. Judge Calibration: ${report.judgeCalibration.calibrated ? "PASS" : "FAIL"} (agreement=${(report.judgeCalibration.agreement * 100).toFixed(1)}%, precision=${(report.judgeCalibration.precision * 100).toFixed(1)}%, recall=${(report.judgeCalibration.recall * 100).toFixed(1)}%)`,
  );
  console.log(
    `3. Promoted Bad Cases into Regression Suite: ${report.promotedBadCases.map((p) => `${p.caseId} [${p.failureTags.join(",")}]`).join(" ; ")}`,
  );
  console.log(
    `4. Generated Prompt Patch Diff: ${report.promptPatchSummary.patchFile}`,
  );
  console.log(formatComparisonReport(report.comparison));
  console.log(
    `5. Final Ship Gate: ${report.shipGatePassed ? "PASS — READY TO SHIP v2" : "BLOCKED — FIX CALIBRATION OR REGRESSIONS"}`,
  );
  if (!report.shipGatePassed) {
    process.exitCode = 1;
  }
}
