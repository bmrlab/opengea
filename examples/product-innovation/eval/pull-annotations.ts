import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  GeaOpenApiClient,
  readGeaConfigFromEnv,
  type GeaAnnotatedTrace,
} from "../lib/gea-client.ts";
import { EXAMPLE_ROOT } from "../lib/pipeline.ts";
import {
  FAILURE_MODE_TAGS,
  type FailureModeTag,
} from "../lib/schema.ts";
import {
  parseStructuredReviewValue,
  REVIEW_FEEDBACK_KEY,
  REVIEW_SCORE_KEY,
} from "../lib/structured-annotation.ts";
import {
  defaultAnnotationsPath,
  defaultRubricPath,
  readLocalAnnotations,
  writeRubric,
  readRubric,
} from "./lib/storage.ts";
import type {
  ExecutableRubric,
  FailureClusterSummary,
  LocalAnnotationRecord,
} from "./lib/types.ts";

const GUARDRAIL_BY_TAG: Record<FailureModeTag, string> = {
  missing_constraint:
    "Lock explicit retail price ceiling, required channels, and regulatory/ingredient redlines in Step 1 (plan_research) and reject any violating concept in Step 5.",
  hallucinated_source:
    "Enforce strict evidenceId validation against Step 2 desk_research output; reject unknown IDs and fabricated metrics at tool boundary.",
  generic_insight:
    "Require every Step 3 insight to state a concrete scenario-level consumerTension backed by >=1 evidenceId; ban generic health/tasty clichés.",
  homogenized_concept:
    "Require 3 explicitly declared, non-overlapping differentiationAxes (form/packaging/mechanism/occasion) across the 3 concept cards.",
  weak_critique:
    "Require adversarial per-concept constraintChecks in Step 5 and forbid recommending (rank 1) any concept with a failed constraint or compliance risk.",
  tone_mismatch:
    "Audit brandTone alignment explicitly in Step 4 positioning & Step 5 critique against Step 1 hardConstraints.brandTone.",
};

const STRUCTURED_TAG_TO_FAILURE_MODE: Record<string, FailureModeTag> = {
  constraint_violation: "missing_constraint",
  违背硬约束: "missing_constraint",
  evidence_gap: "hallucinated_source",
  "证据不足/编造": "hallucinated_source",
  generic_insight: "generic_insight",
  洞察空泛: "generic_insight",
  tool_misuse: "weak_critique",
  工具调用偏差: "weak_critique",
  format_issue: "homogenized_concept",
  "结构/格式问题": "homogenized_concept",
  instruction_drift: "tone_mismatch",
  未遵循指令: "tone_mismatch",
};

function mapTagToFailureMode(rawTag: string): FailureModeTag | null {
  const trimmed = rawTag.trim();
  if (!trimmed) return null;
  if (isFailureModeTag(trimmed)) return trimmed;
  return STRUCTURED_TAG_TO_FAILURE_MODE[trimmed] ?? null;
}

function isFailureModeTag(value: string): value is FailureModeTag {
  return (FAILURE_MODE_TAGS as readonly string[]).includes(value);
}

/**
 * Normalizes exported GEA Open API annotated traces (`GET /api/v1/annotations`)
 * into LocalAnnotationRecord entries for failure-mode clustering and RSI.
 * Supports both the structured UI codec (`review-feedback` / `review-score` / `step-*-feedback`)
 * and legacy `-pass` / `-score` / `-failure-modes` / `kind: "correction"` records.
 */
export function normalizeGeaAnnotatedTraces(
  items: GeaAnnotatedTrace[],
): LocalAnnotationRecord[] {
  const records: LocalAnnotationRecord[] = [];
  for (const trace of items) {
    const exec = trace.executions[0];
    const failureTags: FailureModeTag[] = [];
    let verdict: "pass" | "fail" = "pass";
    let score = 5;
    let hasScore = false;
    let correction = "";
    let spanId: string | null = null;
    let targetId = "trace";
    let targetScope: "trace" | "step" | "concept" = "trace";

    const pushTag = (raw: string) => {
      const mapped = mapTagToFailureMode(raw);
      if (mapped && !failureTags.includes(mapped)) {
        failureTags.push(mapped);
      }
    };

    for (const ann of trace.annotations) {
      if (ann.span_id && !spanId) {
        spanId = ann.span_id;
        targetScope = "step";
        targetId = ann.span_name?.replace(/^tool:/u, "") || ann.span_id;
      }

      // Structured UI review feedback (`review-feedback` or `step-<slug>-feedback`)
      if (
        (ann.key === REVIEW_FEEDBACK_KEY || ann.key?.endsWith("-feedback")) &&
        typeof ann.value === "string"
      ) {
        const parsed = parseStructuredReviewValue(ann.value);
        if (parsed) {
          if (parsed.label === "fail" || parsed.label === "needs_improvement") {
            verdict = "fail";
          }
          score = hasScore ? Math.min(score, parsed.score) : parsed.score;
          hasScore = true;
          for (const tag of parsed.tags) {
            pushTag(tag);
          }
          if (parsed.note) {
            correction = correction ? `${correction}\n${parsed.note}` : parsed.note;
          }
          if (parsed.stepName && targetScope === "trace") {
            targetScope = "step";
            targetId = parsed.stepName;
          } else if (parsed.stepName && targetId === spanId) {
            targetId = parsed.stepName;
          }
        }
      }

      // Structured UI review score (`review-score` or `step-<slug>-score`) and legacy `-score`
      if (
        (ann.key === REVIEW_SCORE_KEY || ann.key?.endsWith("-score")) &&
        typeof ann.value === "number"
      ) {
        score = hasScore ? Math.min(score, ann.value) : ann.value;
        hasScore = true;
        if (ann.value <= 0.5) {
          verdict = "fail";
        }
      }

      // Legacy boolean pass & failure-modes & correction annotations
      if (ann.key?.endsWith("-pass") && typeof ann.value === "boolean") {
        if (!ann.value) verdict = "fail";
      }
      if (
        ann.key?.endsWith("-failure-modes") &&
        typeof ann.value === "string"
      ) {
        for (const rawTag of ann.value.split(",")) {
          pushTag(rawTag);
        }
      }
      if (ann.kind === "correction" && typeof ann.value === "string") {
        correction = correction ? `${correction}\n${ann.value}` : ann.value;
        verdict = "fail";
      }
    }

    if (failureTags.length > 0) verdict = "fail";

    records.push({
      id: `gea_${trace.trace_id}`,
      traceId: trace.trace_id,
      caseId: exec?.case_id ?? null,
      agentVersion: exec?.version_number ? `v${exec.version_number}` : "live",
      targetScope,
      targetId,
      spanId,
      verdict,
      score,
      failureTags,
      correction,
      author: trace.annotations[0]?.author.name ?? "GEA Reviewer",
      source: "gea_api",
      createdAt: trace.annotated_at,
    });
  }
  return records;
}

export function clusterFailureModes(
  annotations: LocalAnnotationRecord[],
): FailureClusterSummary[] {
  const byTag = new Map<
    FailureModeTag,
    {
      count: number;
      steps: Set<string>;
      cases: Set<string>;
      corrections: string[];
    }
  >();

  for (const ann of annotations) {
    for (const tag of ann.failureTags) {
      const bucket = byTag.get(tag) ?? {
        count: 0,
        steps: new Set<string>(),
        cases: new Set<string>(),
        corrections: [],
      };
      bucket.count += 1;
      bucket.steps.add(`${ann.targetScope}:${ann.targetId}`);
      if (ann.caseId) bucket.cases.add(ann.caseId);
      if (
        ann.correction.trim() &&
        !bucket.corrections.includes(ann.correction.trim())
      ) {
        bucket.corrections.push(ann.correction.trim());
      }
      byTag.set(tag, bucket);
    }
  }

  return [...byTag.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([failureTag, data]) => ({
      failureTag,
      count: data.count,
      affectedSteps: [...data.steps],
      affectedCases: [...data.cases],
      sampleCorrections: data.corrections.slice(0, 3),
      recommendedGuardrail: GUARDRAIL_BY_TAG[failureTag],
    }));
}

export function deriveJudgePromptSummary(
  rubric: ExecutableRubric,
  clusters: FailureClusterSummary[],
): string {
  const dimLines = rubric.dimensions.map(
    (d, i) =>
      `${i + 1}. [${d.kind}${d.gating ? "/GATING" : ""}] ${d.id} (w=${d.weight}): ${d.description}`,
  );
  const clusterLines = clusters.map(
    (c) =>
      `- ${c.failureTag} (${c.count}x in ${c.affectedCases.join(", ") || "live"}): ${c.recommendedGuardrail}`,
  );
  return [
    "You are a calibrated Product Innovation Judge. Score the 5-step trace strictly against the brief hard constraints and Step 2 frozen evidence cards:",
    ...dimLines,
    ...(clusterLines.length > 0
      ? ["Priority failure modes observed in human annotations:", ...clusterLines]
      : []),
  ].join("\n");
}

export async function pullAndClusterAnnotations(options: {
  source?: "auto" | "local" | "gea";
  annotationsPath?: string;
  rubricPath?: string;
  rubricOutPath?: string;
  updateRubricFile?: boolean;
  baseDir?: string;
} = {}): Promise<{
  sourceUsed: "local_demo" | "gea_api";
  annotations: LocalAnnotationRecord[];
  clusters: FailureClusterSummary[];
  rubric: ExecutableRubric;
}> {
  const baseDir = options.baseDir ?? EXAMPLE_ROOT;
  const annotationsPath =
    options.annotationsPath ?? defaultAnnotationsPath(baseDir);
  const rubricPath = options.rubricPath ?? defaultRubricPath(baseDir);
  const rubricOutPath = options.rubricOutPath ?? rubricPath;
  const geaConfig = readGeaConfigFromEnv();
  const mode = options.source ?? "auto";

  let sourceUsed: "local_demo" | "gea_api" = "local_demo";
  let annotations: LocalAnnotationRecord[];

  if (mode === "gea" || (mode === "auto" && geaConfig)) {
    if (!geaConfig) {
      throw new Error(
        "GEA_API_KEY and GEA_API_BASE_URL are required when --source gea is requested.",
      );
    }
    const client = new GeaOpenApiClient(geaConfig);
    const exported = await client.exportWorkspaceAnnotations({
      includeIo: true,
    });
    annotations = normalizeGeaAnnotatedTraces(exported);
    sourceUsed = "gea_api";
  } else {
    annotations = await readLocalAnnotations(annotationsPath);
    sourceUsed = "local_demo";
  }

  const clusters = clusterFailureModes(annotations);
  const currentRubric = await readRubric(rubricPath);
  const updatedRubric: ExecutableRubric = {
    ...currentRubric,
    updatedAt: new Date().toISOString(),
    observedFailureClusters: clusters,
    judgePromptSummary: deriveJudgePromptSummary(currentRubric, clusters),
  };

  if (options.updateRubricFile !== false) {
    await writeRubric(updatedRubric, rubricOutPath);
  }

  return {
    sourceUsed,
    annotations,
    clusters,
    rubric: updatedRubric,
  };
}

function parseCliArgs(argv: string[]) {
  let source: "auto" | "local" | "gea" = "auto";
  let noWrite = false;
  let rubricOutPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--source" && argv[i + 1]) {
      const next = argv[++i];
      if (next === "local" || next === "gea" || next === "auto") source = next;
    } else if (argv[i] === "--no-write") {
      noWrite = true;
    } else if (argv[i] === "--rubric-out" && argv[i + 1]) {
      rubricOutPath = resolve(argv[++i]);
    }
  }
  return { source, noWrite, rubricOutPath };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { source, noWrite, rubricOutPath } = parseCliArgs(process.argv.slice(2));
  const result = await pullAndClusterAnnotations({
    source,
    rubricOutPath,
    updateRubricFile: !noWrite,
  });

  console.log(
    `\n=== Pull Annotations (${result.sourceUsed === "gea_api" ? "Live GEA Open API" : "Local Demo Store"}) ===`,
  );
  console.log(
    `Loaded ${result.annotations.length} annotation(s) across ${new Set(result.annotations.map((a) => a.traceId)).size} trace(s).`,
  );
  console.log("\nFailure-Mode Clusters:");
  if (result.clusters.length === 0) {
    console.log("  (no failure tags recorded)");
  } else {
    for (const c of result.clusters) {
      console.log(
        `  - ${c.failureTag} (${c.count}x) | steps: ${c.affectedSteps.join(", ")} | cases: ${c.affectedCases.join(", ") || "-"}`,
      );
      console.log(`    guardrail: ${c.recommendedGuardrail}`);
    }
  }
  if (!noWrite) {
    console.log(`\nUpdated executable rubric: ${rubricOutPath ?? defaultRubricPath()}`);
  }
}
