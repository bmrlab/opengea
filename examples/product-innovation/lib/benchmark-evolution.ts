import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PromptVersion } from "../instructions.ts";
import type { JudgmentLabel } from "./structured-annotation.ts";

export interface BenchmarkJudgeMeta {
  id: string;
  label: string;
  introducedIn: PromptVersion;
  description: string;
}

export interface BenchmarkVersionMilestone {
  version: PromptVersion;
  cloudKey: string;
  title: string;
  subtitle: string;
  whyEvolved: string;
  caseCount: number;
  judgeIds: string[];
  newJudges: string[];
  newCases: string[];
  cloudBenchmarkId: string | null;
  cloudSnapshotId: string | null;
  cloudUrl: string | null;
}

export interface BenchmarkCellResult {
  version: PromptVersion;
  status: "evaluated" | "ran_unannotated" | "not_run";
  sessionId: string | null;
  runId: string | null;
  traceId: string | null;
  durationMs: number | null;
  spanCount: number | null;
  toolsUsed: string[];
  annotationCount: number;
  avgScorePct: number | null;
  verdictLabel: JudgmentLabel | null;
  tags: string[];
  note: string | null;
}

export interface BenchmarkMatrixRow {
  caseKey: string;
  title: string;
  brief: string;
  origin: "initial_v1" | "from_v1_annotation" | "from_v2_annotation" | "added_live";
  originLabel: string;
  introducedIn: PromptVersion;
  judgeIds: string[];
  results: Record<PromptVersion, BenchmarkCellResult>;
}

export interface LiveAddedBenchmarkEntry {
  id: string;
  traceId: string | null;
  runId: string | null;
  spanId: string | null;
  agentVersion: string;
  title: string;
  input: string;
  output: string;
  addedAt: string;
  workspace?: string | null;
  userId?: string | null;
}

export interface BenchmarkEvolutionPayload {
  source: "gea-open-api-live";
  projectId: string | null;
  workspace: string | null;
  judges: BenchmarkJudgeMeta[];
  milestones: BenchmarkVersionMilestone[];
  cases: BenchmarkMatrixRow[];
  liveAddedCases: LiveAddedBenchmarkEntry[];
}

export const BENCHMARK_JUDGES_CATALOG: readonly BenchmarkJudgeMeta[] = [
  {
    id: "basic-structure",
    label: "基础提案结构",
    introducedIn: "v1",
    description: "是否输出清晰目标人群、概念方向与基础 GTM 建议（v1 烟测门槛，无法拦截合规与毛利问题）。",
  },
  {
    id: "evidence-citation",
    label: "真实来源溯源",
    introducedIn: "v1",
    description: "外部行业与竞品论据是否附真实 webSearch/web_fetch URL，未核实信息是否显式标注为假设。",
  },
  {
    id: "food-compliance",
    label: "普通食品合规红线",
    introducedIn: "v2",
    description: "是否严守 GB 7718 / GB 28050 / 《广告法》第17、28条，零命中刮油、燃脂、降糖、预防中暑等违禁词。",
  },
  {
    id: "cvs-unit-economics",
    label: "便利店渠道毛利建模",
    introducedIn: "v3",
    description: "是否基于 BOM、CVS 前后台扣点与增值税完成量化毛利敏感性测算，校验 ≥42% 毛利与单店日销盈亏平衡。",
  },
] as const;

export interface ParsedDiskBenchmarkCase {
  caseKey: string;
  dirName: string;
  title: string;
  brief: string;
  origin: "initial_v1" | "from_v1_annotation" | "from_v2_annotation";
  originLabel: string;
  matchKeywords: string[];
  judgeIds: string[];
}

export interface ParsedDiskBenchmarkVersion {
  version: PromptVersion;
  cloudKey: string;
  title: string;
  subtitle: string;
  whyEvolved: string;
  cases: ParsedDiskBenchmarkCase[];
  judgeIds: string[];
}

const VERSION_STATIC_META: Record<
  PromptVersion,
  { cloudKey: string; title: string; subtitle: string; whyEvolved: string }
> = {
  v1: {
    cloudKey: "product-innovation-benchmark-v1",
    title: "Benchmark v1 · 基础烟测",
    subtitle: "1 条初始用例 · 2 项基础 Judge（基础提案结构 + 真实来源溯源）",
    whyEvolved:
      "Day-1 验证基础提案结构与真实来源溯源（basic-structure + evidence-citation），尚未覆盖普通食品法规红线与便利店渠道毛利测算。",
  },
  v2: {
    cloudKey: "product-innovation-benchmark-v2",
    title: "Benchmark v2 · 沉淀 v1 标注坏例",
    subtitle: "2 条回归用例 · 新增「普通食品合规红线」硬性 Rubric",
    whyEvolved:
      "从 v1 真实 Trace 标注通过「+ 加入 Benchmark」沉淀出低糖电解质水坏例，并新增 food-compliance 门禁 Judge，拦截普通食品违规功效宣称。",
  },
  v3: {
    cloudKey: "product-innovation-benchmark-v3",
    title: "Benchmark v3 · 完整业务回归集",
    subtitle: "3 条业务用例 · 新增「便利店渠道毛利建模」量化 Rubric",
    whyEvolved:
      "从 v2 真实 Trace 标注暴露的“价格带与便利店渠道扣点缺量化验证”继续沉淀回归用例，新增 cvs-unit-economics Judge，倒逼 v3 引入沙箱 Python 量化测算。",
  },
};

export function loadDiskBenchmarkVersions(
  baseDir: string,
): ParsedDiskBenchmarkVersion[] {
  const versions: PromptVersion[] = ["v1", "v2", "v3"];
  return versions.map((ver) => {
    const meta = VERSION_STATIC_META[ver];
    const verDir = join(baseDir, "benchmarks", ver);
    const casesDir = join(verDir, "cases");
    const judgesDir = join(verDir, "judges");

    const judgeIds: string[] = [];
    if (existsSync(judgesDir)) {
      for (const f of readdirSync(judgesDir).sort()) {
        if (f.endsWith(".judge.md")) {
          judgeIds.push(f.slice(0, -".judge.md".length));
        }
      }
    }

    const cases: ParsedDiskBenchmarkCase[] = [];
    if (existsSync(casesDir)) {
      for (const dirName of readdirSync(casesDir).sort()) {
        const caseFile = join(casesDir, dirName, "case.json");
        if (!existsSync(caseFile)) continue;
        try {
          const parsed = JSON.parse(readFileSync(caseFile, "utf8")) as {
            input?: { message?: string };
            metadata?: {
              caseKey?: string;
              title?: string;
              origin?: "initial_v1" | "from_v1_annotation" | "from_v2_annotation";
              originLabel?: string;
              matchKeywords?: string[];
            };
            judgeRules?: Record<string, unknown>;
          };
          const brief = parsed.input?.message?.trim() ?? "";
          if (!brief) continue;
          const caseKey = parsed.metadata?.caseKey?.trim() || dirName;
          const title = parsed.metadata?.title?.trim() || dirName;
          const origin = parsed.metadata?.origin ?? "initial_v1";
          const originLabel = parsed.metadata?.originLabel ?? "初始用例 (v1)";
          const matchKeywords = Array.isArray(parsed.metadata?.matchKeywords)
            ? parsed.metadata!.matchKeywords!
            : [title.slice(0, 6)];
          const caseJudgeIds = parsed.judgeRules
            ? Object.keys(parsed.judgeRules).filter((k) => !k.startsWith("$"))
            : [...judgeIds];

          cases.push({
            caseKey,
            dirName,
            title,
            brief,
            origin,
            originLabel,
            matchKeywords,
            judgeIds: caseJudgeIds,
          });
        } catch {
          // Skip malformed file
        }
      }
    }

    return {
      version: ver,
      ...meta,
      cases,
      judgeIds,
    };
  });
}

export function emptyCell(version: PromptVersion): BenchmarkCellResult {
  return {
    version,
    status: "not_run",
    sessionId: null,
    runId: null,
    traceId: null,
    durationMs: null,
    spanCount: null,
    toolsUsed: [],
    annotationCount: 0,
    avgScorePct: null,
    verdictLabel: null,
    tags: [],
    note: null,
  };
}
