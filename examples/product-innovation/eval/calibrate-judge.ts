import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  EXAMPLE_ROOT,
  loadBenchmarkSuite,
  runLocalPipeline,
} from "../lib/pipeline.ts";
import type { FailureModeTag, InnovationTrace } from "../lib/schema.ts";
import { evaluateTraceAgainstRubric } from "./lib/judge.ts";
import {
  defaultAnnotationsPath,
  defaultRubricPath,
  readLocalAnnotations,
  readRubric,
} from "./lib/storage.ts";
import type { LocalAnnotationRecord } from "./lib/types.ts";

export type CalibrationRow = {
  traceId: string;
  caseId: string;
  agentVersion: string;
  humanVerdict: "pass" | "fail";
  judgeVerdict: "pass" | "fail";
  agreed: boolean;
  humanFailureTags: FailureModeTag[];
  judgeFailureTags: FailureModeTag[];
  judgeScore: number;
};

export type JudgeCalibrationReport = {
  calibratedAt: string;
  rubricVersion: string;
  totalTraces: number;
  agreedCount: number;
  agreement: number;
  // Positive class = "fail" (bad-case detection)
  tp: number;
  tn: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  thresholds: {
    minAgreement: number;
    minPrecision: number;
    minRecall: number;
  };
  calibrated: boolean;
  rows: CalibrationRow[];
};

function aggregateHumanVerdictByTrace(
  annotations: LocalAnnotationRecord[],
): Map<
  string,
  {
    verdict: "pass" | "fail";
    failureTags: FailureModeTag[];
    caseId: string | null;
    agentVersion: string;
  }
> {
  const byTrace = new Map<
    string,
    {
      verdict: "pass" | "fail";
      failureTags: Set<FailureModeTag>;
      caseId: string | null;
      agentVersion: string;
    }
  >();

  for (const ann of annotations) {
    const existing = byTrace.get(ann.traceId) ?? {
      verdict: "pass" as const,
      failureTags: new Set<FailureModeTag>(),
      caseId: ann.caseId,
      agentVersion: ann.agentVersion,
    };
    if (ann.verdict === "fail" || ann.failureTags.length > 0) {
      existing.verdict = "fail";
    }
    for (const tag of ann.failureTags) {
      existing.failureTags.add(tag);
    }
    if (!existing.caseId && ann.caseId) existing.caseId = ann.caseId;
    byTrace.set(ann.traceId, existing);
  }

  return new Map(
    [...byTrace.entries()].map(([traceId, item]) => [
      traceId,
      {
        verdict: item.verdict,
        failureTags: [...item.failureTags],
        caseId: item.caseId,
        agentVersion: item.agentVersion,
      },
    ]),
  );
}

export async function runJudgeCalibration(options: {
  baseDir?: string;
  annotationsPath?: string;
  rubricPath?: string;
} = {}): Promise<JudgeCalibrationReport> {
  const baseDir = options.baseDir ?? EXAMPLE_ROOT;
  const annotations = await readLocalAnnotations(
    options.annotationsPath ?? defaultAnnotationsPath(baseDir),
  );
  const rubric = await readRubric(
    options.rubricPath ?? defaultRubricPath(baseDir),
  );
  const suite = await loadBenchmarkSuite(resolve(baseDir, "eval/benchmark.json"));
  const caseMap = new Map(suite.cases.map((c) => [c.caseId, c]));

  // Build trace lookup from deterministic frozen-snapshot v1/v2 benchmark runs
  const traceMap = new Map<string, InnovationTrace>();
  for (const benchCase of suite.cases) {
    for (const version of ["v1", "v2"] as const) {
      const trace = await runLocalPipeline({ benchCase, version, baseDir });
      if (!traceMap.has(trace.traceId)) {
        traceMap.set(trace.traceId, trace);
      }
    }
  }

  const humanByTrace = aggregateHumanVerdictByTrace(annotations);
  const rows: CalibrationRow[] = [];
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;

  for (const [traceId, human] of humanByTrace.entries()) {
    const trace = traceMap.get(traceId);
    if (!trace || !trace.caseId) continue;
    const benchCase = caseMap.get(trace.caseId);
    if (!benchCase) continue;

    const evalResult = evaluateTraceAgainstRubric(trace, benchCase, rubric);
    const judgeVerdict: "pass" | "fail" = evalResult.passed ? "pass" : "fail";
    const agreed = human.verdict === judgeVerdict;

    if (human.verdict === "fail" && judgeVerdict === "fail") tp++;
    else if (human.verdict === "pass" && judgeVerdict === "pass") tn++;
    else if (human.verdict === "pass" && judgeVerdict === "fail") fp++;
    else fn++;

    rows.push({
      traceId,
      caseId: trace.caseId,
      agentVersion: trace.agentVersion,
      humanVerdict: human.verdict,
      judgeVerdict,
      agreed,
      humanFailureTags: human.failureTags,
      judgeFailureTags: evalResult.detectedFailureTags,
      judgeScore: evalResult.weightedScore,
    });
  }

  const totalTraces = rows.length;
  const agreedCount = tp + tn;
  const agreement = totalTraces > 0 ? agreedCount / totalTraces : 0;
  const precision = tp + fp > 0 ? tp / (tp + fp) : totalTraces > 0 ? 1 : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : totalTraces > 0 ? 1 : 0;
  const f1 =
    precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const thresholds = {
    minAgreement: rubric.calibrationPolicy.minAgreement,
    minPrecision: rubric.calibrationPolicy.minPrecision,
    minRecall: rubric.calibrationPolicy.minRecall,
  };
  const calibrated =
    totalTraces > 0 &&
    agreement >= thresholds.minAgreement &&
    precision >= thresholds.minPrecision &&
    recall >= thresholds.minRecall;

  return {
    calibratedAt: new Date().toISOString(),
    rubricVersion: rubric.rubricVersion,
    totalTraces,
    agreedCount,
    agreement: Number(agreement.toFixed(4)),
    tp,
    tn,
    fp,
    fn,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    thresholds,
    calibrated,
    rows,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  let rubricPath: string | undefined;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--rubric" && argv[i + 1]) {
      rubricPath = resolve(argv[++i]);
    }
  }
  const report = await runJudgeCalibration({ rubricPath });
  console.log("\n=== Judge <-> Human Calibration Report ===");
  console.log(
    `Labeled Traces: ${report.totalTraces} | Agreement: ${(report.agreement * 100).toFixed(1)}% (${report.agreedCount}/${report.totalTraces})`,
  );
  console.log(
    `Bad-Case Detection -> Precision: ${(report.precision * 100).toFixed(1)}% | Recall: ${(report.recall * 100).toFixed(1)}% | F1: ${(report.f1 * 100).toFixed(1)}% (TP=${report.tp}, TN=${report.tn}, FP=${report.fp}, FN=${report.fn})`,
  );
  console.log(
    `Calibration Gate (agreement >= ${(report.thresholds.minAgreement * 100).toFixed(0)}%, precision >= ${(report.thresholds.minPrecision * 100).toFixed(0)}%, recall >= ${(report.thresholds.minRecall * 100).toFixed(0)}%): ${report.calibrated ? "CALIBRATED — SAFE TO AUTOMATE" : "NOT CALIBRATED — REFINE RUBRIC FIRST"}`,
  );
  console.log("");
  for (const row of report.rows) {
    console.log(
      `  ${row.caseId.padEnd(25)} (${row.agentVersion}) | Human=${row.humanVerdict.padEnd(4)} | Judge=${row.judgeVerdict.padEnd(4)} | ${row.agreed ? "MATCH" : "MISMATCH"} | humanTags=[${row.humanFailureTags.join(",")}] judgeTags=[${row.judgeFailureTags.join(",")}]`,
    );
  }
  console.log("");
  if (!report.calibrated) {
    process.exitCode = 1;
  }
}
