import {
  instructionsV1,
  instructionsV2,
  instructionsV3,
  type PromptVersion,
} from "../instructions.ts";

export interface PromptDiffLine {
  type: "context" | "added" | "removed";
  text: string;
}

export interface PromptDiffBundle {
  from: PromptVersion;
  to: PromptVersion;
  title: string;
  addedCount: number;
  removedCount: number;
  lines: PromptDiffLine[];
}

export interface LiveVersionAnnotationPreview {
  traceId: string;
  target: string;
  judgment: string;
  label: "pass" | "needs_improvement" | "fail";
  score: number;
  tags: string[];
  note: string;
  updatedAt: string;
}

export interface LiveVersionMetrics {
  version: PromptVersion;
  slug: string;
  agentId: string | null;
  label: string;
  shortLabel: string;
  tagline: string;
  sessionCount: number;
  traceCount: number;
  annotationCount: number;
  avgScorePct: number | null;
  passCount: number;
  warnCount: number;
  failCount: number;
  avgLatencyMs: number | null;
  latestSessionId: string | null;
  latestTraceId: string | null;
  recentAnnotations: LiveVersionAnnotationPreview[];
  promptText: string;
}

export interface EvolutionStoryPayload {
  storyId: string;
  source: "gea-open-api-live";
  sourceLabel: string;
  heroCase: {
    caseId: string;
    snapshotId: string;
    title: string;
    subtitle: string;
    brief: string;
  };
  versions: LiveVersionMetrics[];
  diffs: {
    v1ToV2: PromptDiffBundle;
    v2ToV3: PromptDiffBundle;
  };
  remoteBenchmarks?: {
    source: "gea-open-api";
    projectId: string;
    items: unknown[];
  } | null;
}

export const HERO_SPARKLING_TEA_CASE = {
  caseId: "zero-sugar-sparkling-tea",
  snapshotId: "zero-sugar-sparkling-tea",
  title: "无糖气泡茶（Zero-Sugar Sparkling Tea）",
  subtitle: "5.0–6.5 元便利店价格带 · 真茶原萃 + 绵密微气 · 零人工甜味剂",
  brief:
    "帮我为 25–35 岁一线城市职场人群设计一款便利店 5.0–6.5 元价格带的无糖气泡茶新品，要求 0 糖 0 卡、不含人工甜味剂、突出真茶原萃和绵密微气，并严格符合中国普通食品合规红线，给出新品立项结论与 GTM 方案。",
} as const;

export const VERSION_DESCRIPTORS: ReadonlyArray<{
  version: PromptVersion;
  defaultSlug: string;
  label: string;
  shortLabel: string;
  tagline: string;
  promptText: string;
}> = [
  {
    version: "v1",
    defaultSlug: "product-innovation-v1",
    label: "v1 朴素初版",
    shortLabel: "v1",
    tagline: "仅 webSearch · 无正文深读、无合规手册与毛利建模",
    promptText: instructionsV1,
  },
  {
    version: "v2",
    defaultSlug: "product-innovation-v2",
    label: "v2 证据强化",
    shortLabel: "v2",
    tagline: "内置 webSearch 真实溯源 + 合规红线手册（loadSkill）",
    promptText: instructionsV2,
  },
  {
    version: "v3",
    defaultSlug: "product-innovation-v3",
    label: "v3 成熟版",
    shortLabel: "v3",
    tagline: "桌面研究 + 合规/渠道手册 + 沙箱 Python 毛利敏感性建模",
    promptText: instructionsV3,
  },
];

/**
 * Computes an exact LCS line-by-line diff between two prompt strings.
 */
export function computeLineDiff(before: string, after: string): PromptDiffLine[] {
  const a = before.split(/\r?\n/u);
  const b = after.split(/\r?\n/u);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const lines: PromptDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: "context", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ type: "removed", text: a[i]! });
      i += 1;
    } else {
      lines.push({ type: "added", text: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    lines.push({ type: "removed", text: a[i]! });
    i += 1;
  }
  while (j < n) {
    lines.push({ type: "added", text: b[j]! });
    j += 1;
  }
  return lines;
}

function buildDiffBundle(
  from: PromptVersion,
  to: PromptVersion,
  title: string,
  before: string,
  after: string,
): PromptDiffBundle {
  const lines = computeLineDiff(before, after);
  let addedCount = 0;
  let removedCount = 0;
  for (const line of lines) {
    if (line.type === "added") addedCount += 1;
    if (line.type === "removed") removedCount += 1;
  }
  return { from, to, title, addedCount, removedCount, lines };
}

export function buildEmptyLiveEvolutionStory(
  slugsByVersion?: Partial<Record<PromptVersion, string>>,
): EvolutionStoryPayload {
  return {
    storyId: "zero-sugar-sparkling-tea-v1-v2-v3",
    source: "gea-open-api-live",
    sourceLabel: "实时聚合自 GEA Open API V1（真实 Sessions / OTel Traces / Annotations）",
    heroCase: { ...HERO_SPARKLING_TEA_CASE },
    versions: VERSION_DESCRIPTORS.map((d) => ({
      version: d.version,
      slug: slugsByVersion?.[d.version] ?? d.defaultSlug,
      agentId: null,
      label: d.label,
      shortLabel: d.shortLabel,
      tagline: d.tagline,
      sessionCount: 0,
      traceCount: 0,
      annotationCount: 0,
      avgScorePct: null,
      passCount: 0,
      warnCount: 0,
      failCount: 0,
      avgLatencyMs: null,
      latestSessionId: null,
      latestTraceId: null,
      recentAnnotations: [],
      promptText: d.promptText,
    })),
    diffs: {
      v1ToV2: buildDiffBundle(
        "v1",
        "v2",
        "v1 朴素初版 → v2 证据强化（硬约束锁定 + 证据零编造）",
        instructionsV1,
        instructionsV2,
      ),
      v2ToV3: buildDiffBundle(
        "v2",
        "v3",
        "v2 证据强化 → v3 成熟版（三轴差异化矩阵 + 5 维量化自审 + Cache 前缀）",
        instructionsV2,
        instructionsV3,
      ),
    },
    remoteBenchmarks: null,
  };
}
