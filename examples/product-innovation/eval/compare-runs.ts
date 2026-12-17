import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXAMPLE_ROOT } from "../lib/pipeline.ts";
import { formatComparisonReport } from "./lib/report.ts";
import { readRunReport, writeJsonFile } from "./lib/storage.ts";
import type {
  BenchmarkRunReport,
  CaseDiffStatus,
  RunComparisonReport,
} from "./lib/types.ts";

export function compareBenchmarkRuns(
  baseline: BenchmarkRunReport,
  candidate: BenchmarkRunReport,
): RunComparisonReport {
  const candidateByCase = new Map(candidate.cases.map((c) => [c.caseId, c]));
  const cases: RunComparisonReport["cases"] = [];

  let improvedCount = 0;
  let regressedCount = 0;
  let bothPassedCount = 0;
  let bothFailedCount = 0;

  for (const baseCase of baseline.cases) {
    const candCase = candidateByCase.get(baseCase.caseId);
    if (!candCase) continue;

    let status: CaseDiffStatus;
    if (!baseCase.passed && candCase.passed) {
      status = "improved";
      improvedCount++;
    } else if (baseCase.passed && !candCase.passed) {
      status = "regressed";
      regressedCount++;
    } else if (baseCase.passed && candCase.passed) {
      status = "both_passed";
      bothPassedCount++;
    } else {
      status = "both_failed";
      bothFailedCount++;
    }

    cases.push({
      caseId: baseCase.caseId,
      title: baseCase.title,
      status,
      baselinePassed: baseCase.passed,
      candidatePassed: candCase.passed,
      baselineScore: baseCase.weightedScore,
      candidateScore: candCase.weightedScore,
      baselineFailures: baseCase.detectedFailureTags,
      candidateFailures: candCase.detectedFailureTags,
    });
  }

  const allDimIds = [
    ...new Set([
      ...Object.keys(baseline.summary.dimensionAverages),
      ...Object.keys(candidate.summary.dimensionAverages),
    ]),
  ];
  const dimensionDeltas = allDimIds.map((dimensionId) => {
    const baselineAvg = baseline.summary.dimensionAverages[dimensionId] ?? 0;
    const candidateAvg = candidate.summary.dimensionAverages[dimensionId] ?? 0;
    return {
      dimensionId,
      baselineAvg: Number(baselineAvg.toFixed(3)),
      candidateAvg: Number(candidateAvg.toFixed(3)),
      delta: Number((candidateAvg - baselineAvg).toFixed(3)),
    };
  });

  return {
    baselineRunId: baseline.runId,
    candidateRunId: candidate.runId,
    baselineVersion: baseline.agentVersion,
    candidateVersion: candidate.agentVersion,
    comparedAt: new Date().toISOString(),
    summary: {
      totalCases: cases.length,
      baselinePassRate: baseline.summary.passRate,
      candidatePassRate: candidate.summary.passRate,
      passRateDelta: Number(
        (candidate.summary.passRate - baseline.summary.passRate).toFixed(4),
      ),
      baselineAvgScore: baseline.summary.avgWeightedScore,
      candidateAvgScore: candidate.summary.avgWeightedScore,
      scoreDelta: Number(
        (
          candidate.summary.avgWeightedScore -
          baseline.summary.avgWeightedScore
        ).toFixed(4),
      ),
      avgLatencyDeltaMs:
        candidate.summary.avgDurationMs - baseline.summary.avgDurationMs,
      avgTokenDelta:
        candidate.summary.avgTotalTokens - baseline.summary.avgTotalTokens,
      improvedCount,
      regressedCount,
      bothPassedCount,
      bothFailedCount,
      zeroRegressionGatePassed: regressedCount === 0,
    },
    dimensionDeltas,
    cases,
  };
}

function parseCliArgs(argv: string[]) {
  let baselinePath = resolve(EXAMPLE_ROOT, "eval/runs/v1.json");
  let candidatePath = resolve(EXAMPLE_ROOT, "eval/runs/v2.json");
  let outPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--baseline" && argv[i + 1]) {
      baselinePath = resolve(argv[++i]);
    } else if (argv[i] === "--candidate" && argv[i + 1]) {
      candidatePath = resolve(argv[++i]);
    } else if (argv[i] === "--out" && argv[i + 1]) {
      outPath = resolve(argv[++i]);
    }
  }
  return { baselinePath, candidatePath, outPath };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { baselinePath, candidatePath, outPath } = parseCliArgs(
    process.argv.slice(2),
  );
  const baseline = await readRunReport(baselinePath);
  const candidate = await readRunReport(candidatePath);
  const comparison = compareBenchmarkRuns(baseline, candidate);
  console.log(formatComparisonReport(comparison));
  if (outPath) {
    await writeJsonFile(outPath, comparison);
    console.log(`Saved comparison report: ${outPath}`);
  }
  if (!comparison.summary.zeroRegressionGatePassed) {
    process.exitCode = 1;
  }
}
