import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PromptVersion } from "../instructions.ts";
import {
  EXAMPLE_ROOT,
  loadBenchmarkSuite,
  runLocalPipeline,
} from "../lib/pipeline.ts";
import { evaluateTraceAgainstRubric } from "./lib/judge.ts";
import { formatBenchmarkRunSummary } from "./lib/report.ts";
import {
  defaultRubricPath,
  readRubric,
  writeJsonFile,
} from "./lib/storage.ts";
import type { BenchmarkRunReport, CaseEvaluationResult } from "./lib/types.ts";
import type { InnovationTrace } from "../lib/schema.ts";

export async function executeBenchmarkRun(options: {
  version: PromptVersion;
  benchmarkPath?: string;
  rubricPath?: string;
  outputPath?: string;
  baseDir?: string;
  caseIds?: string[];
}): Promise<BenchmarkRunReport> {
  const baseDir = options.baseDir ?? EXAMPLE_ROOT;
  const suite = await loadBenchmarkSuite(
    options.benchmarkPath ?? resolve(baseDir, "eval/benchmark.json"),
  );
  const rubric = await readRubric(
    options.rubricPath ?? defaultRubricPath(baseDir),
  );

  const selectedCases =
    options.caseIds && options.caseIds.length > 0
      ? suite.cases.filter((c) => options.caseIds!.includes(c.caseId))
      : suite.cases;

  const results: CaseEvaluationResult[] = [];
  const traces: InnovationTrace[] = [];

  for (const benchCase of selectedCases) {
    const trace = await runLocalPipeline({
      benchCase,
      version: options.version,
      baseDir,
    });
    const evaluated = evaluateTraceAgainstRubric(trace, benchCase, rubric);
    traces.push(trace);
    results.push(evaluated);
  }

  const totalCases = results.length;
  const passedCases = results.filter((r) => r.passed).length;
  const failedCases = totalCases - passedCases;
  const passRate = totalCases > 0 ? passedCases / totalCases : 0;
  const avgWeightedScore =
    totalCases > 0
      ? results.reduce((sum, r) => sum + r.weightedScore, 0) / totalCases
      : 0;
  const avgDurationMs =
    totalCases > 0
      ? Math.round(
          results.reduce((sum, r) => sum + r.durationMs, 0) / totalCases,
        )
      : 0;
  const avgTotalTokens =
    totalCases > 0
      ? Math.round(
          results.reduce((sum, r) => sum + r.totalTokens, 0) / totalCases,
        )
      : 0;

  const dimensionAverages: Record<string, number> = {};
  for (const dim of rubric.dimensions) {
    const scores = results
      .map((r) => r.dimensions.find((d) => d.dimensionId === dim.id)?.score)
      .filter((s): s is number => typeof s === "number");
    dimensionAverages[dim.id] =
      scores.length > 0
        ? Number(
            (scores.reduce((sum, s) => sum + s, 0) / scores.length).toFixed(3),
          )
        : 0;
  }

  const report: BenchmarkRunReport = {
    runId: `bench_${options.version}_${Date.now()}`,
    suiteId: suite.suiteId,
    agentVersion: options.version,
    rubricVersion: rubric.rubricVersion,
    judgeMode: "local_rubric",
    executedAt: new Date().toISOString(),
    summary: {
      totalCases,
      passedCases,
      failedCases,
      passRate: Number(passRate.toFixed(4)),
      avgWeightedScore: Number(avgWeightedScore.toFixed(4)),
      avgDurationMs,
      avgTotalTokens,
      dimensionAverages,
    },
    cases: results,
    traces,
  };

  const outPath =
    options.outputPath ??
    resolve(baseDir, "eval/runs", `${options.version}.json`);
  await writeJsonFile(outPath, report);

  return report;
}

export function parseBenchmarkCliArgs(argv: string[]) {
  let version: PromptVersion = "v1";
  let outputPath: string | undefined;
  let rubricPath: string | undefined;
  let caseIds: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--version") {
      const next = argv[++i];
      if (next === "v1" || next === "v2" || next === "v3") {
        version = next;
      } else {
        throw new Error(
          `Unsupported --version "${next ?? ""}". Expected one of: v1, v2, v3.`,
        );
      }
    } else if (argv[i] === "--out" && argv[i + 1]) {
      outputPath = resolve(argv[++i]);
    } else if (argv[i] === "--rubric" && argv[i + 1]) {
      rubricPath = resolve(argv[++i]);
    } else if (argv[i] === "--cases" && argv[i + 1]) {
      caseIds = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return { version, outputPath, rubricPath, caseIds };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { version, outputPath, rubricPath, caseIds } = parseBenchmarkCliArgs(
    process.argv.slice(2),
  );
  const report = await executeBenchmarkRun({
    version,
    outputPath,
    rubricPath,
    caseIds,
  });
  console.log(formatBenchmarkRunSummary(report));
  console.log(
    `Saved run artifact: ${outputPath ?? resolve(EXAMPLE_ROOT, "eval/runs", `${version}.json`)}`,
  );
}
