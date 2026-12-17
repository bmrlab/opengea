/**
 * Unified "Goldilocks" Structured Annotation model and GEA Open API V1 codec.
 *
 * Persists strictly via real GEA Open API V1 `PUT /api/v1/traces/{trace_id}/annotations`
 * ad-hoc keyed fields (`key` in lowercase kebab-case + optional 16-hex `span_id`),
 * matching `@gea-ai/contract` `traceAnnotationSetBodySchema` 100%.
 */

export type JudgmentLabel = "pass" | "needs_improvement" | "fail";
export type JudgmentScore = 1 | 0.5 | 0;

export interface JudgmentOption {
  label: JudgmentLabel;
  score: JudgmentScore;
  title: string;
  tone: "pass" | "warn" | "fail";
}

export const JUDGMENT_OPTIONS: readonly JudgmentOption[] = [
  { label: "pass", score: 1, title: "合格", tone: "pass" },
  { label: "needs_improvement", score: 0.5, title: "待改进", tone: "warn" },
  { label: "fail", score: 0, title: "严重问题", tone: "fail" },
] as const;

export interface TuningDimensionChip {
  id: string;
  label: string;
}

export const TUNING_DIMENSION_CHIPS: readonly TuningDimensionChip[] = [
  { id: "constraint_violation", label: "违背硬约束" },
  { id: "evidence_gap", label: "证据不足/编造" },
  { id: "generic_insight", label: "洞察空泛" },
  { id: "tool_misuse", label: "工具调用偏差" },
  { id: "format_issue", label: "结构/格式问题" },
  { id: "instruction_drift", label: "未遵循指令" },
] as const;

export const EXPECTED_BEHAVIOR_PLACEHOLDER =
  "写下期望表现或改法（将直接作为 Coding Agent 自动调优依据）...";

export const REVIEW_SCORE_KEY = "review-score";
export const REVIEW_FEEDBACK_KEY = "review-feedback";

export interface StructuredAnnotationDraft {
  label: JudgmentLabel;
  score: JudgmentScore;
  tags: string[];
  note: string;
}

export interface AnnotationTargetRef {
  kind: "message" | "tool";
  spanId?: string | null;
  toolName?: string | null;
}

export interface RawTraceAnnotation {
  id: string;
  trace_id: string;
  span_id: string | null;
  artifact_id?: string | null;
  key: string | null;
  schema_id?: string | null;
  kind: "correction" | null;
  value: boolean | number | string;
  created_by_user_id?: string | null;
  created_by_user_name?: string | null;
  created_at?: string;
  updated_at: string;
}

export interface StructuredAnnotationRecord extends StructuredAnnotationDraft {
  targetKey: string;
  kind: "message" | "tool";
  spanId: string | null;
  toolName: string | null;
  annotationIds: string[];
  updatedAt: string;
  author: string | null;
}

export interface V1KeyedAnnotationPutBody {
  span_id?: string;
  key: string;
  value: number | boolean | string;
}

export function judgmentByLabel(label: JudgmentLabel): JudgmentOption {
  return (
    JUDGMENT_OPTIONS.find((opt) => opt.label === label) ?? JUDGMENT_OPTIONS[1]!
  );
}

export function judgmentFromScore(score: number): JudgmentOption {
  if (score >= 0.85) return JUDGMENT_OPTIONS[0]!;
  if (score >= 0.25) return JUDGMENT_OPTIONS[1]!;
  return JUDGMENT_OPTIONS[2]!;
}

export function toKebabSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned || "step";
}

function normalizeTagLabel(raw: string): string {
  const trimmed = raw.trim();
  const matched = TUNING_DIMENSION_CHIPS.find(
    (c) => c.id === trimmed || c.label === trimmed,
  );
  return matched ? matched.label : trimmed;
}

/**
 * Formats a structured review into a concise, human-readable AND deterministically
 * parseable string stored in `key: "review-feedback"` (or `step-<slug>-feedback`).
 */
export function formatStructuredReviewValue(
  draft: StructuredAnnotationDraft,
  fallbackToolName?: string | null,
): string {
  const opt = judgmentByLabel(draft.label);
  const metaParts = [
    opt.title,
    `label=${opt.label}`,
    `score=${opt.score}`,
  ];
  if (fallbackToolName) {
    metaParts.push(`step=${fallbackToolName}`);
  }
  const cleanTags = [...new Set(draft.tags.map(normalizeTagLabel).filter(Boolean))];
  let firstLine = `[${metaParts.join(" | ")}]`;
  if (cleanTags.length > 0) {
    firstLine += ` 标签: ${cleanTags.join("、")}`;
  }
  const cleanNote = draft.note.trim();
  if (cleanNote) {
    return `${firstLine}\n期望表现: ${cleanNote}`;
  }
  return firstLine;
}

/**
 * Parses a string created by `formatStructuredReviewValue`.
 */
export function parseStructuredReviewValue(raw: string): {
  label: JudgmentLabel;
  score: JudgmentScore;
  tags: string[];
  note: string;
  stepName: string | null;
} | null {
  const text = raw.trim();
  const headerMatch = /^\[([^\]]+)\](.*)$/su.exec(text);
  if (!headerMatch) return null;

  const headerInner = headerMatch[1] ?? "";
  const rest = (headerMatch[2] ?? "").trim();

  const labelMatch = /label=(pass|needs_improvement|fail)/u.exec(headerInner);
  if (!labelMatch) return null;

  const label = labelMatch[1] as JudgmentLabel;
  const opt = judgmentByLabel(label);
  const stepMatch = /step=([^|\]]+)/u.exec(headerInner);
  const stepName = stepMatch?.[1]?.trim() || null;

  const lines = rest.split(/\r?\n/u);
  const firstLine = (lines[0] ?? "").trim();
  let tags: string[] = [];
  let noteLines: string[] = [];

  if (firstLine.startsWith("标签:")) {
    const rawTags = firstLine.slice("标签:".length).trim();
    tags = rawTags
      .split(/[、,，]/u)
      .map(normalizeTagLabel)
      .filter(Boolean);
    noteLines = lines.slice(1);
  } else if (firstLine.startsWith("期望表现:")) {
    noteLines = lines;
  } else {
    noteLines = lines;
  }

  const joinedNote = noteLines.join("\n").trim();
  const note = joinedNote.startsWith("期望表现:")
    ? joinedNote.slice("期望表现:".length).trim()
    : joinedNote;

  return {
    label,
    score: opt.score,
    tags,
    note,
    stepName,
  };
}

/**
 * Builds the exact 100% V1-valid `PUT /api/v1/traces/{trace_id}/annotations` payloads
 * for a structured annotation (atomic score + structured feedback upsert).
 */
export function buildStructuredAnnotationBodies(
  draft: StructuredAnnotationDraft,
  target: AnnotationTargetRef,
): V1KeyedAnnotationPutBody[] {
  const opt = judgmentByLabel(draft.label);
  const normalizedDraft: StructuredAnnotationDraft = {
    label: opt.label,
    score: opt.score,
    tags: [...new Set(draft.tags.map(normalizeTagLabel).filter(Boolean))],
    note: draft.note.trim(),
  };

  if (target.kind === "tool" && target.spanId) {
    return [
      {
        span_id: target.spanId,
        key: REVIEW_SCORE_KEY,
        value: normalizedDraft.score,
      },
      {
        span_id: target.spanId,
        key: REVIEW_FEEDBACK_KEY,
        value: formatStructuredReviewValue(normalizedDraft),
      },
    ];
  }

  if (target.kind === "tool" && target.toolName) {
    const slug = toKebabSlug(target.toolName);
    return [
      {
        key: `step-${slug}-score`,
        value: normalizedDraft.score,
      },
      {
        key: `step-${slug}-feedback`,
        value: formatStructuredReviewValue(normalizedDraft, target.toolName),
      },
    ];
  }

  return [
    {
      key: REVIEW_SCORE_KEY,
      value: normalizedDraft.score,
    },
    {
      key: REVIEW_FEEDBACK_KEY,
      value: formatStructuredReviewValue(normalizedDraft),
    },
  ];
}

function classifyStructuredKey(
  ann: RawTraceAnnotation,
): { targetKey: string; field: "score" | "feedback"; stepSlug?: string } | null {
  if (!ann.key) return null;
  if (ann.key === REVIEW_SCORE_KEY) {
    return {
      targetKey: ann.span_id ? `span:${ann.span_id}` : "trace",
      field: "score",
    };
  }
  if (ann.key === REVIEW_FEEDBACK_KEY) {
    return {
      targetKey: ann.span_id ? `span:${ann.span_id}` : "trace",
      field: "feedback",
    };
  }
  const stepScore = /^step-([a-z0-9-]+)-score$/u.exec(ann.key);
  if (stepScore && !ann.span_id) {
    return {
      targetKey: `step:${stepScore[1]}`,
      field: "score",
      stepSlug: stepScore[1],
    };
  }
  const stepFeedback = /^step-([a-z0-9-]+)-feedback$/u.exec(ann.key);
  if (stepFeedback && !ann.span_id) {
    return {
      targetKey: `step:${stepFeedback[1]}`,
      field: "feedback",
      stepSlug: stepFeedback[1],
    };
  }
  return null;
}

/**
 * Groups raw GEA V1 trace annotations into unified structured reviews per target
 * (`trace`, `span:<id>`, or `step:<slug>`), while preserving any external/legacy
 * annotations in `other`.
 */
export function groupTraceAnnotations<T extends RawTraceAnnotation>(
  items: T[],
  spanNameById?: Record<string, string>,
): {
  structured: StructuredAnnotationRecord[];
  other: T[];
} {
  type Bucket = {
    targetKey: string;
    spanId: string | null;
    stepSlug: string | null;
    scoreVal: number | null;
    feedbackParsed: ReturnType<typeof parseStructuredReviewValue>;
    ids: string[];
    updatedAt: string;
    author: string | null;
  };

  const buckets = new Map<string, Bucket>();
  const other: T[] = [];

  for (const ann of items) {
    const info = classifyStructuredKey(ann);
    if (!info) {
      other.push(ann);
      continue;
    }

    let bucket = buckets.get(info.targetKey);
    if (!bucket) {
      bucket = {
        targetKey: info.targetKey,
        spanId: ann.span_id ?? null,
        stepSlug: info.stepSlug ?? null,
        scoreVal: null,
        feedbackParsed: null,
        ids: [],
        updatedAt: ann.updated_at,
        author: ann.created_by_user_name ?? null,
      };
      buckets.set(info.targetKey, bucket);
    }

    bucket.ids.push(ann.id);
    if (ann.updated_at > bucket.updatedAt) {
      bucket.updatedAt = ann.updated_at;
    }
    if (!bucket.author && ann.created_by_user_name) {
      bucket.author = ann.created_by_user_name;
    }

    if (info.field === "score" && typeof ann.value === "number") {
      bucket.scoreVal = ann.value;
    } else if (info.field === "feedback" && typeof ann.value === "string") {
      bucket.feedbackParsed = parseStructuredReviewValue(ann.value);
    }
  }

  const structured: StructuredAnnotationRecord[] = [];
  for (const bucket of buckets.values()) {
    const parsed = bucket.feedbackParsed;
    const opt = parsed
      ? judgmentByLabel(parsed.label)
      : bucket.scoreVal !== null
        ? judgmentFromScore(bucket.scoreVal)
        : JUDGMENT_OPTIONS[1]!;

    const kind: "message" | "tool" =
      bucket.spanId || bucket.stepSlug ? "tool" : "message";
    const resolvedToolName =
      (bucket.spanId && spanNameById?.[bucket.spanId]) ||
      parsed?.stepName ||
      bucket.stepSlug ||
      null;

    structured.push({
      targetKey: bucket.targetKey,
      kind,
      spanId: bucket.spanId,
      toolName: resolvedToolName,
      label: opt.label,
      score: opt.score,
      tags: parsed?.tags ?? [],
      note: parsed?.note ?? "",
      annotationIds: bucket.ids,
      updatedAt: bucket.updatedAt,
      author: bucket.author,
    });
  }

  // Whole-trace review first, then newest updated first
  structured.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "message" ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return { structured, other };
}

/**
 * Formats the understated at-rest summary pill text (e.g. `合格` or `待改进 · 证据不足/编造`).
 */
export function formatStructuredSummaryPill(record: StructuredAnnotationDraft): {
  text: string;
  tone: "pass" | "warn" | "fail";
} {
  const opt = judgmentByLabel(record.label);
  if (record.tags.length > 0) {
    const extra = record.tags.length > 1 ? ` +${record.tags.length - 1}` : "";
    return {
      text: `${opt.title} · ${record.tags[0]}${extra}`,
      tone: opt.tone,
    };
  }
  const cleanNote = record.note.trim();
  if (cleanNote) {
    const preview =
      cleanNote.length > 16 ? `${cleanNote.slice(0, 16)}…` : cleanNote;
    return {
      text: `${opt.title} · ${preview}`,
      tone: opt.tone,
    };
  }
  return {
    text: opt.title,
    tone: opt.tone,
  };
}

export function findStructuredReviewForMessage(
  structured: StructuredAnnotationRecord[],
): StructuredAnnotationRecord | null {
  return structured.find((r) => r.kind === "message" && !r.spanId) ?? null;
}

export function findStructuredReviewForToolStep(
  structured: StructuredAnnotationRecord[],
  toolName: string,
  spanId?: string | null,
): StructuredAnnotationRecord | null {
  if (spanId) {
    const bySpan = structured.find((r) => r.spanId === spanId);
    if (bySpan) return bySpan;
  }
  const slug = toKebabSlug(toolName);
  return (
    structured.find(
      (r) =>
        !r.spanId &&
        (r.targetKey === `step:${slug}` ||
          (r.toolName && toKebabSlug(r.toolName) === slug)),
    ) ?? null
  );
}
