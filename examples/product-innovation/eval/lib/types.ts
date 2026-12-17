import type {
  FailureModeTag,
  InnovationTrace,
  PipelineStepKey,
} from "../../lib/schema.ts";
import type { PromptVersion } from "../../instructions.ts";

export type LocalAnnotationRecord = {
  id: string;
  traceId: string;
  caseId: string | null;
  agentVersion: string;
  targetScope: "trace" | "step" | "concept";
  targetId: string;
  spanId: string | null;
  verdict: "pass" | "fail";
  score: number;
  failureTags: FailureModeTag[];
  correction: string;
  author: string;
  source: "local_demo" | "gea_api";
  createdAt: string;
};

export type RubricDimension = {
  id: string;
  title: string;
  kind: "deterministic_gate" | "rubric_judge";
  gating: boolean;
  weight: number;
  targetSteps: PipelineStepKey[];
  failureTag: FailureModeTag;
  description: string;
};

export type FailureClusterSummary = {
  failureTag: FailureModeTag;
  count: number;
  affectedSteps: string[];
  affectedCases: string[];
  sampleCorrections: string[];
  recommendedGuardrail: string;
};

export type ExecutableRubric = {
  rubricVersion: string;
  updatedAt: string;
  calibrationPolicy: {
    minAgreement: number;
    minPrecision: number;
    minRecall: number;
    note: string;
  };
  passThreshold: number;
  dimensions: RubricDimension[];
  observedFailureClusters: FailureClusterSummary[];
  judgePromptSummary?: string;
};

export type DimensionScore = {
  dimensionId: string;
  title: string;
  kind: "deterministic_gate" | "rubric_judge";
  gating: boolean;
  weight: number;
  score: number; // 0..1
  pass: boolean;
  failureTag?: FailureModeTag;
  rationale: string;
};

export type CaseEvaluationResult = {
  caseId: string;
  title: string;
  traceId: string;
  agentVersion: string;
  passed: boolean;
  weightedScore: number;
  gatingPassed: boolean;
  detectedFailureTags: FailureModeTag[];
  dimensions: DimensionScore[];
  durationMs: number;
  totalTokens: number;
  recommendedConceptId: string;
  recommendedConceptName: string;
};

export type BenchmarkRunReport = {
  runId: string;
  suiteId: string;
  agentVersion: PromptVersion;
  rubricVersion: string;
  judgeMode: "local_rubric" | "live_llm";
  executedAt: string;
  summary: {
    totalCases: number;
    passedCases: number;
    failedCases: number;
    passRate: number;
    avgWeightedScore: number;
    avgDurationMs: number;
    avgTotalTokens: number;
    dimensionAverages: Record<string, number>;
  };
  cases: CaseEvaluationResult[];
  traces: InnovationTrace[];
};

export type CaseDiffStatus =
  | "improved"
  | "regressed"
  | "both_passed"
  | "both_failed";

export type RunComparisonReport = {
  baselineRunId: string;
  candidateRunId: string;
  baselineVersion: string;
  candidateVersion: string;
  comparedAt: string;
  summary: {
    totalCases: number;
    baselinePassRate: number;
    candidatePassRate: number;
    passRateDelta: number;
    baselineAvgScore: number;
    candidateAvgScore: number;
    scoreDelta: number;
    avgLatencyDeltaMs: number;
    avgTokenDelta: number;
    improvedCount: number;
    regressedCount: number;
    bothPassedCount: number;
    bothFailedCount: number;
    zeroRegressionGatePassed: boolean;
  };
  dimensionDeltas: Array<{
    dimensionId: string;
    baselineAvg: number;
    candidateAvg: number;
    delta: number;
  }>;
  cases: Array<{
    caseId: string;
    title: string;
    status: CaseDiffStatus;
    baselinePassed: boolean;
    candidatePassed: boolean;
    baselineScore: number;
    candidateScore: number;
    baselineFailures: FailureModeTag[];
    candidateFailures: FailureModeTag[];
  }>;
};
