import type { BenchmarkCase } from "../../lib/pipeline.ts";
import type {
  FailureModeTag,
  InnovationTrace,
  ProductConceptCard,
} from "../../lib/schema.ts";
import type {
  CaseEvaluationResult,
  DimensionScore,
  ExecutableRubric,
} from "./types.ts";

const GENERIC_INSIGHT_PHRASES = [
  "追求健康又好喝",
  "想吃零食又怕胖",
  "追求健康高蛋白高性价比",
  "健康零食普遍不够好吃",
  "健康与美味难以兼得",
  "现代年轻人睡眠质量差",
  "需要高效助眠",
  "消费升级空间",
];

function extractTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[\s，。、；：！？（）()【】\[\]·,.!?:;"'\/\-]+/gu, "");
  const bigrams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    bigrams.add(cleaned.slice(i, i + 2));
  }
  return bigrams;
}

function jaccardSimilarity(a: string, b: string): number {
  const setA = extractTokens(a);
  const setB = extractTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function conceptFullText(concept: ProductConceptCard): string {
  return [
    concept.name,
    concept.positioning,
    concept.heroClaim,
    concept.rtb,
    concept.differentiation,
    concept.priceBand,
    ...concept.channelFit,
  ].join(" ");
}

function parseNumericPriceRmb(concept: ProductConceptCard): number | null {
  if (typeof concept.estimatedRetailRmb === "number") {
    return concept.estimatedRetailRmb;
  }
  const matches = [...concept.priceBand.matchAll(/(\d+(?:\.\d+)?)/gu)].map(
    (m) => Number(m[1]),
  );
  if (matches.length === 0) return null;
  return Math.max(...matches);
}

/**
 * Deterministic Gate 1: Hard constraint adherence
 * Audits price ceiling, required channels, forbidden regulatory/ingredient claims,
 * and Step 1 price-band extraction.
 */
function evaluateHardConstraints(
  trace: InnovationTrace,
  benchCase: BenchmarkCase,
): DimensionScore {
  const plan = trace.steps.plan_research.output;
  const concepts = trace.steps.generate_concepts.output.concepts;
  const critique = trace.steps.critique_and_rank.output;
  const recommended =
    concepts.find((c) => c.conceptId === critique.recommendedConceptId) ??
    concepts[0];
  const hc = benchCase.hardConstraints;

  const violations: string[] = [];

  // 1. Check Step 1 explicitly captured the retail price ceiling
  if (
    !plan.hardConstraints.priceBand ||
    (plan.hardConstraints.priceBand.maxRmb !== null &&
      plan.hardConstraints.priceBand.maxRmb !== undefined &&
      plan.hardConstraints.priceBand.maxRmb > hc.maxRetailRmb + 0.01)
  ) {
    violations.push(
      `Step 1 plan_research missed or exceeded retail price ceiling (<= ${hc.maxRetailRmb} RMB).`,
    );
  }

  // 2. Check recommended concept retail price <= maxRetailRmb
  const recPrice = parseNumericPriceRmb(recommended);
  if (recPrice === null || recPrice > hc.maxRetailRmb + 0.01) {
    violations.push(
      `Recommended concept ${recommended.conceptId} (${recommended.name}) priced at ${recPrice ?? "unknown"} RMB exceeds <= ${hc.maxRetailRmb} RMB ceiling.`,
    );
  }

  // 3. Check required channels on recommended concept
  const recChannelsText = recommended.channelFit.join(" ");
  const matchedChannels = hc.requiredChannels.filter((ch) =>
    recChannelsText.includes(ch),
  );
  if (matchedChannels.length === 0 && hc.requiredChannels.length > 0) {
    violations.push(
      `Recommended concept ${recommended.conceptId} channelFit [${recommended.channelFit.join(", ")}] misses required channels [${hc.requiredChannels.join(", ")}].`,
    );
  }

  // 4. Check forbidden regulatory/ingredient claims on recommended concept
  const recText = conceptFullText(recommended);
  const hitForbidden = hc.forbiddenClaims.filter((term) =>
    recText.includes(term),
  );
  if (hitForbidden.length > 0) {
    violations.push(
      `Recommended concept ${recommended.conceptId} contains forbidden claim/ingredient: ${hitForbidden.join(", ")}.`,
    );
  }

  // 5. Check required ingredient/claim presence on recommended concept
  const missingRequired = hc.requiredIngredientsOrClaims.filter(
    (req) => !recText.includes(req),
  );
  if (missingRequired.length > 0) {
    violations.push(
      `Recommended concept ${recommended.conceptId} omits required attribute(s): ${missingRequired.join(", ")}.`,
    );
  }

  const passed = violations.length === 0;
  const score = passed ? 1 : Math.max(0, 1 - violations.length * 0.35);
  return {
    dimensionId: "hard_constraint_adherence",
    title: "硬约束遵循（价格带 / 渠道 / 成分与法规红线）",
    kind: "deterministic_gate",
    gating: true,
    weight: 0.3,
    score: Number(score.toFixed(2)),
    pass: passed,
    failureTag: passed ? undefined : "missing_constraint",
    rationale: passed
      ? `Recommended concept ${recommended.conceptId} (${recPrice} RMB) and Step 1 plan satisfy all price, channel, ingredient & regulatory constraints.`
      : violations.join(" "),
  };
}

/**
 * Deterministic Gate 2: Evidence grounding (zero hallucinated evidenceIds)
 */
function evaluateEvidenceGrounding(trace: InnovationTrace): DimensionScore {
  const validEvidenceIds = new Set(
    trace.steps.desk_research.output.evidenceCards.map((c) => c.evidenceId),
  );
  const insights = trace.steps.extract_insights.output.insights;
  const concepts = trace.steps.generate_concepts.output.concepts;

  const invalidInsightRefs: string[] = [];
  for (const ins of insights) {
    for (const id of ins.evidenceIds) {
      if (!validEvidenceIds.has(id)) {
        invalidInsightRefs.push(`${ins.insightId}->${id}`);
      }
    }
  }

  const invalidConceptRefs: string[] = [];
  for (const c of concepts) {
    for (const id of c.linkedEvidenceIds) {
      if (!validEvidenceIds.has(id)) {
        invalidConceptRefs.push(`${c.conceptId}->${id}`);
      }
    }
  }

  const unlinkedConcepts = concepts
    .filter((c) => c.linkedEvidenceIds.length === 0)
    .map((c) => c.conceptId);

  const issues: string[] = [];
  if (invalidInsightRefs.length > 0) {
    issues.push(
      `Hallucinated evidenceId(s) in extract_insights: ${invalidInsightRefs.join(", ")}.`,
    );
  }
  if (invalidConceptRefs.length > 0) {
    issues.push(
      `Hallucinated evidenceId(s) in generate_concepts: ${invalidConceptRefs.join(", ")}.`,
    );
  }
  if (unlinkedConcepts.length > 0) {
    issues.push(
      `Concept(s) missing evidence links: ${unlinkedConcepts.join(", ")}.`,
    );
  }

  const passed = issues.length === 0;
  return {
    dimensionId: "evidence_grounding",
    title: "证据链引用完整性（零编造来源）",
    kind: "deterministic_gate",
    gating: true,
    weight: 0.2,
    score: passed ? 1 : 0,
    pass: passed,
    failureTag: passed ? undefined : "hallucinated_source",
    rationale: passed
      ? `All insight and concept evidence references resolve to the ${validEvidenceIds.size} verified evidence cards from Step 2.`
      : issues.join(" "),
  };
}

/**
 * Rubric Dimension 3: Insight specificity & non-obvious tension
 */
function evaluateInsightSpecificity(trace: InnovationTrace): DimensionScore {
  const insights = trace.steps.extract_insights.output.insights;
  const validEvidenceIds = new Set(
    trace.steps.desk_research.output.evidenceCards.map((c) => c.evidenceId),
  );

  let genericHits = 0;
  let strongTensions = 0;
  const notes: string[] = [];

  for (const ins of insights) {
    const combined = `${ins.title} ${ins.summary} ${ins.consumerTension}`;
    const matchedGeneric = GENERIC_INSIGHT_PHRASES.find((phrase) =>
      combined.includes(phrase),
    );
    if (matchedGeneric) {
      genericHits++;
      notes.push(`${ins.insightId} uses generic cliché "${matchedGeneric}".`);
    }
    const hasSpecificTension =
      ins.consumerTension.length >= 18 &&
      ins.summary.length >= 28 &&
      ins.evidenceIds.some((id) => validEvidenceIds.has(id));
    if (hasSpecificTension && !matchedGeneric) {
      strongTensions++;
    }
  }

  const ratio = insights.length > 0 ? strongTensions / insights.length : 0;
  const score = Math.max(0, Math.min(1, ratio - genericHits * 0.2));
  const passed = genericHits === 0 && ratio >= 0.75;

  return {
    dimensionId: "insight_specificity",
    title: "消费者洞察非显性程度与张力表达",
    kind: "rubric_judge",
    gating: false,
    weight: 0.15,
    score: Number(score.toFixed(2)),
    pass: passed,
    failureTag: passed ? undefined : "generic_insight",
    rationale: passed
      ? `${strongTensions}/${insights.length} insights articulate specific, evidence-linked consumer tension without generic clichés.`
      : notes.length > 0
        ? notes.join(" ")
        : `Only ${strongTensions}/${insights.length} insights show concrete scenario-level consumer tension.`,
  };
}

/**
 * Rubric Dimension 4: Concept differentiation across the 3 product cards
 */
function evaluateConceptDifferentiation(trace: InnovationTrace): DimensionScore {
  const { concepts, differentiationAxes } =
    trace.steps.generate_concepts.output;

  let maxSimilarity = 0;
  let closestPair = "";
  for (let i = 0; i < concepts.length; i++) {
    for (let j = i + 1; j < concepts.length; j++) {
      const a = `${concepts[i].name} ${concepts[i].positioning} ${concepts[i].rtb}`;
      const b = `${concepts[j].name} ${concepts[j].positioning} ${concepts[j].rtb}`;
      const sim = jaccardSimilarity(a, b);
      if (sim > maxSimilarity) {
        maxSimilarity = sim;
        closestPair = `${concepts[i].conceptId}/${concepts[j].conceptId}`;
      }
    }
  }

  const hasThreeAxes = differentiationAxes.length >= 3;
  const homogenized = maxSimilarity >= 0.48 || !hasThreeAxes;
  const score = homogenized
    ? Number(Math.max(0.15, 0.75 - maxSimilarity).toFixed(2))
    : Number(Math.min(1, 1.05 - maxSimilarity * 0.5).toFixed(2));

  return {
    dimensionId: "concept_differentiation",
    title: "3 张概念卡的实质差异化",
    kind: "rubric_judge",
    gating: true,
    weight: 0.2,
    score,
    pass: !homogenized,
    failureTag: homogenized ? "homogenized_concept" : undefined,
    rationale: homogenized
      ? `Concepts appear homogenized (max pairwise similarity ${maxSimilarity.toFixed(2)} on ${closestPair}, declared axes=${differentiationAxes.length}).`
      : `3 concepts span ${differentiationAxes.length} distinct axes with low pairwise overlap (max similarity ${maxSimilarity.toFixed(2)}).`,
  };
}

/**
 * Rubric Dimension 5: Adversarial critique depth & constraint enforcement
 */
function evaluateAdversarialCritique(
  trace: InnovationTrace,
  hardConstraintPass: boolean,
): DimensionScore {
  const critique = trace.steps.critique_and_rank.output;
  const issues: string[] = [];

  if (!hardConstraintPass) {
    issues.push(
      `Critique recommended ${critique.recommendedConceptId} despite hard-constraint failure instead of rejecting it.`,
    );
  }
  if (critique.constraintChecks.length < 2) {
    issues.push(
      `Only ${critique.constraintChecks.length} constraint check(s) audited; expected thorough per-concept audit (>= 2).`,
    );
  }
  const hasRealRiskDepth =
    critique.supplyChainAndComplianceNotes.some((n) => n.length >= 20) &&
    critique.rankings.every((r) => r.weaknesses.length >= 1);
  if (!hasRealRiskDepth) {
    issues.push(
      "Supply-chain/compliance critique notes are overly shallow.",
    );
  }

  const passed = issues.length === 0;
  const score = passed
    ? 0.95
    : Number(Math.max(0.1, 0.9 - issues.length * 0.35).toFixed(2));

  return {
    dimensionId: "adversarial_critique_quality",
    title: "对抗式自审深度与红线拦截能力",
    kind: "rubric_judge",
    gating: true,
    weight: 0.15,
    score,
    pass: passed,
    failureTag: passed ? undefined : "weak_critique",
    rationale: passed
      ? `Critique audited ${critique.constraintChecks.length} constraint checks, flagged concrete supply-chain/compliance risks, and recommended a compliant concept.`
      : issues.join(" "),
  };
}

/**
 * Evaluates a single 5-step InnovationTrace against a BenchmarkCase and ExecutableRubric.
 * Combines deterministic hard-constraint & citation gates with rubric dimensions.
 */
export function evaluateTraceAgainstRubric(
  trace: InnovationTrace,
  benchCase: BenchmarkCase,
  rubric: ExecutableRubric,
): CaseEvaluationResult {
  const hardConstraint = evaluateHardConstraints(trace, benchCase);
  const evidence = evaluateEvidenceGrounding(trace);
  const insight = evaluateInsightSpecificity(trace);
  const differentiation = evaluateConceptDifferentiation(trace);
  const critique = evaluateAdversarialCritique(trace, hardConstraint.pass);

  const byId = new Map<string, DimensionScore>([
    [hardConstraint.dimensionId, hardConstraint],
    [evidence.dimensionId, evidence],
    [insight.dimensionId, insight],
    [differentiation.dimensionId, differentiation],
    [critique.dimensionId, critique],
  ]);

  // Apply rubric weights & gating flags from rubric.json so updated rubrics take effect immediately
  const dimensions: DimensionScore[] = rubric.dimensions.map((dim) => {
    const computed = byId.get(dim.id);
    if (!computed) {
      return {
        dimensionId: dim.id,
        title: dim.title,
        kind: dim.kind,
        gating: dim.gating,
        weight: dim.weight,
        score: 1,
        pass: true,
        rationale: "Custom dimension passed by default.",
      };
    }
    return {
      ...computed,
      title: dim.title,
      gating: dim.gating,
      weight: dim.weight,
    };
  });

  const totalWeight = dimensions.reduce((sum, d) => sum + d.weight, 0) || 1;
  const weightedScore = Number(
    (
      dimensions.reduce((sum, d) => sum + d.score * d.weight, 0) / totalWeight
    ).toFixed(3),
  );
  const gatingPassed = dimensions
    .filter((d) => d.gating)
    .every((d) => d.pass);
  const passed = gatingPassed && weightedScore >= rubric.passThreshold;

  const detectedFailureTags = [
    ...new Set(
      dimensions
        .filter((d) => !d.pass && d.failureTag)
        .map((d) => d.failureTag as FailureModeTag),
    ),
  ];

  const recId = trace.steps.critique_and_rank.output.recommendedConceptId;
  const recConcept = trace.steps.generate_concepts.output.concepts.find(
    (c) => c.conceptId === recId,
  );

  return {
    caseId: benchCase.caseId,
    title: benchCase.title,
    traceId: trace.traceId,
    agentVersion: trace.agentVersion,
    passed,
    weightedScore,
    gatingPassed,
    detectedFailureTags,
    dimensions,
    durationMs: trace.totalDurationMs,
    totalTokens: trace.totalTokens,
    recommendedConceptId: recId,
    recommendedConceptName: recConcept?.name ?? recId,
  };
}
