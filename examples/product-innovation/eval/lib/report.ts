import type {
  BenchmarkRunReport,
  RunComparisonReport,
} from "./types.ts";

function pad(text: string, width: number): string {
  return text.length >= width
    ? `${text.slice(0, Math.max(1, width - 1))}…`
    : text + " ".repeat(width - text.length);
}

export function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatSignedPct(delta: number): string {
  const sign = delta > 0 ? "+" : "";
  return `${sign}${(delta * 100).toFixed(1)}pp`;
}

export function formatSignedNumber(delta: number, digits = 2): string {
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(digits)}`;
}

export function formatBenchmarkRunSummary(report: BenchmarkRunReport): string {
  const lines: string[] = [];
  lines.push(
    `\n=== Benchmark Run: ${report.agentVersion} (${report.runId}) ===`,
  );
  lines.push(
    `Suite: ${report.suiteId} | Rubric: v${report.rubricVersion} | Mode: ${report.judgeMode}`,
  );
  lines.push(
    `Pass Rate: ${report.summary.passedCases}/${report.summary.totalCases} (${formatPct(report.summary.passRate)}) | Avg Score: ${report.summary.avgWeightedScore.toFixed(3)} | Avg Latency: ${report.summary.avgDurationMs}ms | Avg Tokens: ${report.summary.avgTotalTokens}`,
  );
  lines.push("");
  lines.push(
    `${pad("Case ID", 26)} ${pad("Verdict", 8)} ${pad("Score", 7)} ${pad("Tokens", 8)} Failure Tags`,
  );
  lines.push("-".repeat(86));
  for (const c of report.cases) {
    lines.push(
      `${pad(c.caseId, 26)} ${pad(c.passed ? "PASS" : "FAIL", 8)} ${pad(c.weightedScore.toFixed(2), 7)} ${pad(String(c.totalTokens), 8)} ${c.detectedFailureTags.join(", ") || "-"}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function formatComparisonReport(report: RunComparisonReport): string {
  const s = report.summary;
  const lines: string[] = [];
  lines.push(
    `\n=== Before vs After Comparison: ${report.baselineVersion} -> ${report.candidateVersion} ===`,
  );
  lines.push(
    `Pass Rate: ${formatPct(s.baselinePassRate)} -> ${formatPct(s.candidatePassRate)} (${formatSignedPct(s.passRateDelta)})`,
  );
  lines.push(
    `Avg Score: ${s.baselineAvgScore.toFixed(3)} -> ${s.candidateAvgScore.toFixed(3)} (${formatSignedNumber(s.scoreDelta, 3)})`,
  );
  lines.push(
    `Latency Delta: ${formatSignedNumber(s.avgLatencyDeltaMs, 0)}ms | Token Delta: ${formatSignedNumber(s.avgTokenDelta, 0)} tok`,
  );
  lines.push(
    `Transitions: improved(fail->pass)=${s.improvedCount}, regressed(pass->fail)=${s.regressedCount}, both_passed=${s.bothPassedCount}, both_failed=${s.bothFailedCount}`,
  );
  lines.push(
    `Zero-Regression Gate: ${s.zeroRegressionGatePassed ? "PASS (0 pass->fail regressions)" : `FAIL (${s.regressedCount} regression(s) detected!)`}`,
  );
  lines.push("");
  lines.push("Per-Dimension Scores:");
  lines.push(
    `  ${pad("Dimension", 30)} ${pad("Baseline", 10)} ${pad("Candidate", 10)} Delta`,
  );
  lines.push(`  ${"-".repeat(62)}`);
  for (const d of report.dimensionDeltas) {
    lines.push(
      `  ${pad(d.dimensionId, 30)} ${pad(d.baselineAvg.toFixed(2), 10)} ${pad(d.candidateAvg.toFixed(2), 10)} ${formatSignedNumber(d.delta, 2)}`,
    );
  }
  lines.push("");
  lines.push("Per-Case Transitions:");
  lines.push(
    `  ${pad("Case ID", 26)} ${pad("Transition", 16)} ${pad("Base->Cand", 14)} Notes`,
  );
  lines.push(`  ${"-".repeat(86)}`);
  for (const c of report.cases) {
    const label =
      c.status === "improved"
        ? "FAIL -> PASS"
        : c.status === "regressed"
          ? "PASS -> FAIL [!]"
          : c.status === "both_passed"
            ? "PASS -> PASS"
            : "FAIL -> FAIL";
    const note =
      c.status === "improved"
        ? `Fixed: ${c.baselineFailures.join(", ")}`
        : c.status === "regressed"
          ? `REGRESSED: ${c.candidateFailures.join(", ")}`
          : c.candidateFailures.length > 0
            ? `Remaining: ${c.candidateFailures.join(", ")}`
            : "Stable";
    lines.push(
      `  ${pad(c.caseId, 26)} ${pad(label, 16)} ${pad(`${c.baselineScore.toFixed(2)} -> ${c.candidateScore.toFixed(2)}`, 14)} ${note}`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
