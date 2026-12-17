import { z } from "zod";

export const PIPELINE_STEPS = [
  "plan_research",
  "desk_research",
  "extract_insights",
  "generate_concepts",
  "critique_and_rank",
] as const;

export type PipelineStepKey = (typeof PIPELINE_STEPS)[number];

export const FAILURE_MODE_TAGS = [
  "missing_constraint",
  "hallucinated_source",
  "generic_insight",
  "homogenized_concept",
  "weak_critique",
  "tone_mismatch",
] as const;

export type FailureModeTag = (typeof FAILURE_MODE_TAGS)[number];

export const webUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === "https:" || parsed.protocol === "http:") &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    },
    { message: "Must be a clean http(s) URL without credentials." },
  );

// Step 1: plan_research
export const priceBandConstraintSchema = z.object({
  minRmb: z.number().nonnegative().nullable().optional(),
  maxRmb: z.number().positive().nullable().optional(),
  label: z.string().trim().min(1).max(120),
});

export const hardConstraintsSchema = z.object({
  priceBand: priceBandConstraintSchema.nullable().optional(),
  channels: z.array(z.string().trim().min(1).max(80)).default([]),
  brandTone: z.array(z.string().trim().min(1).max(80)).default([]),
  regulatoryOrIngredientLimits: z
    .array(z.string().trim().min(1).max(160))
    .default([]),
  other: z.array(z.string().trim().min(1).max(160)).default([]),
});

export const researchPlanSchema = z.object({
  briefSummary: z.string().trim().min(1).max(500),
  category: z.string().trim().min(1).max(120),
  targetPersona: z.string().trim().min(1).max(240),
  consumptionOccasion: z.string().trim().min(1).max(240),
  competitorSet: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  hardConstraints: hardConstraintsSchema,
  researchQueries: z.array(z.string().trim().min(2).max(200)).min(1).max(6),
});

export type ResearchPlan = z.infer<typeof researchPlanSchema>;

// Step 2: desk_research
export const evidenceCardSchema = z.object({
  evidenceId: z
    .string()
    .regex(/^ev_[a-z0-9_-]{2,32}$/u, "Use stable evidenceId like ev_01."),
  source: z.string().trim().min(1).max(160),
  url: webUrlSchema,
  claim: z.string().trim().min(1).max(600),
  date: z.string().trim().min(4).max(32),
  relevance: z.enum(["high", "medium", "low"]),
  excerpt: z.string().trim().max(1200).optional(),
});

export const deskResearchOutputSchema = z.object({
  mode: z.enum(["live_web_search", "live_exa", "frozen_snapshot"]),
  snapshotId: z.string().trim().min(1).max(120).nullable().optional(),
  retrievedAt: z.string(),
  queriesRun: z.array(z.string().trim().min(1).max(200)).min(1).max(8),
  evidenceCards: z.array(evidenceCardSchema).min(1).max(20),
  evidenceGaps: z.array(z.string().trim().min(1).max(300)).default([]),
});

export type EvidenceCard = z.infer<typeof evidenceCardSchema>;
export type DeskResearchOutput = z.infer<typeof deskResearchOutputSchema>;

// Step 3: extract_insights
export const consumerInsightSchema = z.object({
  insightId: z
    .string()
    .regex(/^ins_[a-z0-9_-]{2,32}$/u, "Use stable insightId like ins_01."),
  kind: z.enum(["pain_point", "whitespace"]),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(500),
  consumerTension: z.string().trim().min(1).max(300),
  evidenceIds: z.array(z.string().min(1)).min(1).max(8),
});

export const extractInsightsOutputSchema = z.object({
  insights: z.array(consumerInsightSchema).min(3).max(5),
  discardedHypotheses: z.array(z.string().trim().min(1).max(240)).default([]),
});

export type ConsumerInsight = z.infer<typeof consumerInsightSchema>;
export type ExtractInsightsOutput = z.infer<typeof extractInsightsOutputSchema>;

// Step 4: generate_concepts
export const productConceptCardSchema = z.object({
  conceptId: z
    .string()
    .regex(/^c_[a-z0-9_-]{1,24}$/u, "Use stable conceptId like c_1."),
  name: z.string().trim().min(1).max(120),
  positioning: z.string().trim().min(1).max(260),
  heroClaim: z.string().trim().min(1).max(220),
  rtb: z.string().trim().min(1).max(400),
  targetPersona: z.string().trim().min(1).max(200),
  priceBand: z.string().trim().min(1).max(80),
  estimatedRetailRmb: z.number().positive().nullable().optional(),
  channelFit: z.array(z.string().trim().min(1).max(80)).default([]),
  differentiation: z.string().trim().min(1).max(360),
  risks: z.array(z.string().trim().min(1).max(240)).min(1).max(6),
  linkedInsightIds: z.array(z.string().min(1)).min(1).max(6),
  linkedEvidenceIds: z.array(z.string().min(1)).default([]),
});

export const generateConceptsOutputSchema = z.object({
  concepts: z.array(productConceptCardSchema).length(3),
  differentiationAxes: z.array(z.string().trim().min(1).max(140)).default([]),
});

export type ProductConceptCard = z.infer<typeof productConceptCardSchema>;
export type GenerateConceptsOutput = z.infer<
  typeof generateConceptsOutputSchema
>;

// Step 5: critique_and_rank
export const constraintCheckSchema = z.object({
  conceptId: z.string().min(1),
  constraint: z.string().trim().min(1).max(200),
  status: z.enum(["pass", "fail", "needs_verification"]),
  note: z.string().trim().min(1).max(300),
});

export const conceptRankingSchema = z.object({
  rank: z.number().int().min(1).max(3),
  conceptId: z.string().min(1),
  overallScore: z.number().min(0).max(5),
  verdict: z.enum(["recommend", "backup", "reject"]),
  strengths: z.array(z.string().trim().min(1).max(240)).min(1).max(5),
  weaknesses: z.array(z.string().trim().min(1).max(240)).min(1).max(5),
  complianceAndSupplyRisks: z
    .array(z.string().trim().min(1).max(240))
    .default([]),
});

export const critiqueAndRankOutputSchema = z.object({
  recommendedConceptId: z.string().min(1),
  rankings: z.array(conceptRankingSchema).length(3),
  constraintChecks: z.array(constraintCheckSchema).min(1),
  competitorDifferentiationSummary: z.string().trim().min(1).max(600),
  supplyChainAndComplianceNotes: z
    .array(z.string().trim().min(1).max(300))
    .min(1),
  finalRationale: z.string().trim().min(1).max(800),
});

export type ConstraintCheck = z.infer<typeof constraintCheckSchema>;
export type ConceptRanking = z.infer<typeof conceptRankingSchema>;
export type CritiqueAndRankOutput = z.infer<typeof critiqueAndRankOutputSchema>;

// Observable Trace Span & Full 5-Step Run Trace
export const stepSpanSchema = z.object({
  stepKey: z.enum(PIPELINE_STEPS),
  spanId: z.string().regex(/^[0-9a-f]{16}$/u),
  spanName: z.string().min(1),
  status: z.enum(["ok", "error"]),
  startedAt: z.string(),
  endedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  output: z.unknown(),
});

export type StepSpan = z.infer<typeof stepSpanSchema>;

export const innovationTraceSchema = z.object({
  traceId: z.string().regex(/^[0-9a-f]{32}$/u),
  runId: z.string().min(1),
  caseId: z.string().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  brief: z.string().trim().min(1),
  agentVersion: z.string().min(1),
  model: z.string().min(1),
  origin: z.enum(["live", "dev", "eval", "external"]).default("dev"),
  createdAt: z.string(),
  totalDurationMs: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  steps: z.object({
    plan_research: stepSpanSchema.extend({ output: researchPlanSchema }),
    desk_research: stepSpanSchema.extend({ output: deskResearchOutputSchema }),
    extract_insights: stepSpanSchema.extend({
      output: extractInsightsOutputSchema,
    }),
    generate_concepts: stepSpanSchema.extend({
      output: generateConceptsOutputSchema,
    }),
    critique_and_rank: stepSpanSchema.extend({
      output: critiqueAndRankOutputSchema,
    }),
  }),
});

export type InnovationTrace = z.infer<typeof innovationTraceSchema>;

export const frozenResearchSnapshotSchema = z.object({
  snapshotId: z.string().min(1),
  caseId: z.string().min(1),
  capturedAt: z.string(),
  category: z.string().min(1),
  notes: z.string().optional(),
  evidenceCards: z.array(evidenceCardSchema).min(2),
});

export type FrozenResearchSnapshot = z.infer<
  typeof frozenResearchSnapshotSchema
>;
