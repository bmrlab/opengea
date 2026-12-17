import type { PromptVersion } from "../../instructions.ts";

export type AppRoute = {
  kind: "version";
  version: PromptVersion;
  caseQuery: string | null;
  runIdQuery: string | null;
  sessionIdQuery: string | null;
};

export const VERSION_BADGES: Record<
  PromptVersion,
  { shortTitle: string; badgeText: string; description: string }
> = {
  v1: {
    shortTitle: "v1 朴素初版",
    badgeText: "v1 · 基线 (webSearch)",
    description: "纯 Prompt + 内置 webSearch，无合规手册与渠道算账工具",
  },
  v2: {
    shortTitle: "v2 证据与合规强化",
    badgeText: "v2 · +合规 Skill",
    description: "强制真实 URL 溯源 + 内置法务合规红线手册（loadSkill）",
  },
  v3: {
    shortTitle: "v3 成熟版",
    badgeText: "v3 · +渠道基准 & Python 沙箱",
    description: "桌面研究 + 合规/便利店渠道基准手册 + 沙箱 bash/python3 量化毛利测算",
  },
};

export const CASE_QUERY_KEYWORDS: Record<string, string[]> = {
  "sparkling-tea": ["无糖气泡茶", "气泡茶"],
  "zero-sugar-sparkling-tea": ["无糖气泡茶", "气泡茶"],
  "electrolyte-water": ["电解质水", "低糖电解质"],
  "low-sugar-electrolyte-water": ["电解质水", "低糖电解质"],
  "protein-crisps": ["高蛋白", "脆片", "工位", "轻负担零食"],
  "office-protein-crisps": ["高蛋白", "脆片", "工位", "轻负担零食"],
};

export function parseAppRoute(pathname: string, search: string = ""): AppRoute {
  const cleanPath = pathname.replace(/\/+$/u, "") || "/";
  const params = new URLSearchParams(search);

  const version: PromptVersion =
    cleanPath === "/v1" || cleanPath === "/v2" || cleanPath === "/v3"
      ? (cleanPath.slice(1) as PromptVersion)
      : "v3";

  return {
    kind: "version",
    version,
    caseQuery: params.get("case")?.trim() || null,
    runIdQuery: params.get("runId")?.trim() || null,
    sessionIdQuery: params.get("sessionId")?.trim() || null,
  };
}

export function matchSessionByQuery<T extends { id: string; title?: string | null }>(
  list: T[],
  options: {
    caseQuery?: string | null;
    sessionIdQuery?: string | null;
    runIdQuery?: string | null;
  } = {},
): T | null {
  if (list.length === 0) return null;

  if (options.sessionIdQuery) {
    const byId = list.find((s) => s.id === options.sessionIdQuery);
    if (byId) return byId;
  }
  if (options.runIdQuery) {
    // Local CLI sessions frequently share sessionId === runId
    const byRun = list.find((s) => s.id === options.runIdQuery);
    if (byRun) return byRun;
  }
  if (options.caseQuery) {
    const lower = options.caseQuery.toLowerCase();
    const keywords = CASE_QUERY_KEYWORDS[lower] ?? [options.caseQuery];
    const byCase = list.find((s) => {
      const title = (s.title ?? "").toLowerCase();
      return keywords.some((kw) => title.includes(kw.toLowerCase()));
    });
    if (byCase) return byCase;
  }

  const hero = list.find((s) => (s.title ?? "").includes("无糖气泡茶"));
  return hero ?? list[0] ?? null;
}
