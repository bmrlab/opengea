import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { GeaTraceFullResponse, OtlpKeyValue } from "./trace-parser.ts";

export interface LocalTraceIndexEntry {
  traceId: string;
  runIds: string[];
  sessionIds: string[];
  agentNames: string[];
  toolNames: string[];
  spanCount: number;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
  hasRootError: boolean;
  hasToolError: boolean;
  dirPath: string;
}

const RETIRED_PSEUDO_TOOLS = new Set([
  "plan_research",
  "desk_research",
  "extract_insights",
  "generate_concepts",
  "critique_and_rank",
]);

export function isLegacyPseudoToolTrace(entry: LocalTraceIndexEntry): boolean {
  return entry.toolNames.some((t) => RETIRED_PSEUDO_TOOLS.has(t));
}

interface CacheBucket {
  scannedAt: number;
  entries: LocalTraceIndexEntry[];
}

const CACHE_TTL_MS = 5_000;
const scanCache = new Map<string, CacheBucket>();

export function defaultLocalTraceRoots(): string[] {
  const override = process.env.GEA_LOCAL_TRACES_ROOT?.trim();
  if (override) return [override];
  return [join(homedir(), ".gea", "state", "daemon", "applications")];
}

export function clearLocalTraceIndexCache(): void {
  scanCache.clear();
}

function readAttrString(
  attrs: OtlpKeyValue[] | undefined,
  key: string,
): string | null {
  if (!Array.isArray(attrs)) return null;
  for (const attr of attrs) {
    if (attr?.key !== key) continue;
    const val = attr.value;
    if (!val || typeof val !== "object") continue;
    if (typeof val.stringValue === "string" && val.stringValue.trim()) {
      return val.stringValue.trim();
    }
    if (val.intValue !== undefined && val.intValue !== null) {
      return String(val.intValue);
    }
  }
  return null;
}

function nanoToBigInt(raw: string | number | undefined): bigint | null {
  if (raw === undefined || raw === null || raw === "") return null;
  try {
    return typeof raw === "number" ? BigInt(Math.trunc(raw)) : BigInt(raw);
  } catch {
    return null;
  }
}

function nanoToIso(ns: bigint | null): string | null {
  if (ns === null || ns <= 0n) return null;
  const ms = Number(ns / 1_000_000n);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

async function collectTraceDirs(roots: string[]): Promise<Array<{ traceId: string; dirPath: string }>> {
  const found = new Map<string, string>();
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;

    // Support either `<applicationsRoot>/<appId>/.gea/traces/v1/<traceId>`
    // or a direct `<tracesV1Root>/<traceId>` directory (handy for tests).
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (/^[0-9a-f]{32}$/iu.test(entry.name)) {
        found.set(entry.name.toLowerCase(), join(root, entry.name));
        continue;
      }
      const tracesV1 = join(root, entry.name, ".gea", "traces", "v1");
      if (!existsSync(tracesV1)) continue;
      const traceDirs = await readdir(tracesV1, { withFileTypes: true }).catch(() => []);
      for (const td of traceDirs) {
        if (!td.isDirectory() || !/^[0-9a-f]{32}$/iu.test(td.name)) continue;
        found.set(td.name.toLowerCase(), join(tracesV1, td.name));
      }
    }
  }

  return [...found.entries()].map(([traceId, dirPath]) => ({ traceId, dirPath }));
}

async function indexTraceDir(
  traceId: string,
  dirPath: string,
): Promise<LocalTraceIndexEntry | null> {
  const files = (await readdir(dirPath).catch(() => []))
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  if (files.length === 0) return null;

  const runIds = new Set<string>();
  const sessionIds = new Set<string>();
  const agentNames = new Set<string>();
  const toolNames = new Set<string>();
  let spanCount = 0;
  let hasRootError = false;
  let hasToolError = false;
  let minNs: bigint | null = null;
  let maxNs: bigint | null = null;

  for (const file of files) {
    const content = await readFile(join(dirPath, file), "utf8").catch(() => "");
    if (!content) continue;
    for (const line of content.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      let parsed: {
        resourceSpans?: Array<{
          scopeSpans?: Array<{
            spans?: Array<{
              name?: string;
              startTimeUnixNano?: string | number;
              endTimeUnixNano?: string | number;
              attributes?: OtlpKeyValue[];
            }>;
          }>;
        }>;
      };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        continue;
      }
      for (const rs of parsed.resourceSpans ?? []) {
        for (const ss of rs.scopeSpans ?? []) {
          for (const sp of ss.spans ?? []) {
            spanCount += 1;
            const sAny = sp as { status?: { code?: number | string }; parentSpanId?: string };
            const isErr = sAny.status?.code === 2 || sAny.status?.code === "STATUS_CODE_ERROR";
            if (!sAny.parentSpanId && isErr) {
              hasRootError = true;
            }
            const spName = typeof sp.name === "string" ? sp.name : "";
            if (isErr && (spName.startsWith("execute_tool ") || spName.startsWith("tool:"))) {
              hasToolError = true;
            }
            const sNs = nanoToBigInt(sp.startTimeUnixNano);
            const eNs = nanoToBigInt(sp.endTimeUnixNano);
            if (sNs !== null && (minNs === null || sNs < minNs)) minNs = sNs;
            if (eNs !== null && (maxNs === null || eNs > maxNs)) maxNs = eNs;
            const rid = readAttrString(sp.attributes, "gea.agent.run.id");
            if (rid) runIds.add(rid);
            const cid = readAttrString(sp.attributes, "gen_ai.conversation.id");
            if (cid) sessionIds.add(cid);
            const aname = readAttrString(sp.attributes, "gen_ai.agent.name");
            if (aname) agentNames.add(aname);
            if (!spName.startsWith("context.")) {
              const tname = readAttrString(sp.attributes, "gen_ai.tool.name");
              if (tname) {
                toolNames.add(tname);
              } else if (spName.startsWith("execute_tool ")) {
                const extracted = spName.slice("execute_tool ".length).trim();
                if (extracted) toolNames.add(extracted);
              }
            }
          }
        }
      }
    }
  }

  if (spanCount === 0) return null;
  const durationMs =
    minNs !== null && maxNs !== null && maxNs >= minNs
      ? Number((maxNs - minNs) / 1_000_000n)
      : null;

  return {
    traceId,
    runIds: [...runIds],
    sessionIds: [...sessionIds],
    agentNames: [...agentNames],
    toolNames: [...toolNames],
    spanCount,
    startedAt: nanoToIso(minNs),
    endedAt: nanoToIso(maxNs),
    durationMs,
    hasRootError,
    hasToolError,
    dirPath,
  };
}

export async function scanLocalTraces(
  roots: string[] = defaultLocalTraceRoots(),
): Promise<LocalTraceIndexEntry[]> {
  const key = roots.join("|");
  const cached = scanCache.get(key);
  if (cached && Date.now() - cached.scannedAt < CACHE_TTL_MS) {
    return cached.entries;
  }

  const dirs = await collectTraceDirs(roots);
  const results = await Promise.all(
    dirs.map(({ traceId, dirPath }) => indexTraceDir(traceId, dirPath)),
  );
  const entries = results
    .filter((entry): entry is LocalTraceIndexEntry => entry !== null)
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));

  scanCache.set(key, { scannedAt: Date.now(), entries });
  return entries;
}

export async function findLocalTracesByRunId(
  runId: string,
  roots?: string[],
): Promise<LocalTraceIndexEntry[]> {
  const target = runId.trim();
  if (!target) return [];
  const all = await scanLocalTraces(roots);
  return all.filter((e) => e.runIds.includes(target) || e.sessionIds.includes(target));
}

export async function findLocalTracesBySessionId(
  sessionId: string,
  roots?: string[],
): Promise<LocalTraceIndexEntry[]> {
  const target = sessionId.trim();
  if (!target) return [];
  const all = await scanLocalTraces(roots);
  return all.filter((e) => e.sessionIds.includes(target) || e.runIds.includes(target));
}

export async function readLocalOtlpTraceFull(
  traceId: string,
  roots?: string[],
): Promise<GeaTraceFullResponse | null> {
  const target = traceId.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/u.test(target)) return null;
  const all = await scanLocalTraces(roots);
  const entry = all.find((e) => e.traceId === target);
  if (!entry) return null;

  const files = (await readdir(entry.dirPath).catch(() => []))
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  const resourceSpans: NonNullable<
    NonNullable<GeaTraceFullResponse["data"]>["resourceSpans"]
  > = [];

  for (const file of files) {
    const content = await readFile(join(entry.dirPath, file), "utf8").catch(() => "");
    if (!content) continue;
    for (const line of content.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as {
          resourceSpans?: typeof resourceSpans;
        };
        if (Array.isArray(parsed.resourceSpans)) {
          resourceSpans.push(...parsed.resourceSpans);
        }
      } catch {
        continue;
      }
    }
  }

  return {
    trace: {
      traceId: entry.traceId,
      origin: "dev",
      runId: entry.runIds[0] ?? null,
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      status: "ok",
      sourceProjectId: null,
    },
    data: {
      resourceSpans,
    },
    nextCursor: null,
  };
}

/**
 * Derives a concise, human-readable sidebar title from a session's real first user prompt
 * when the GEA session record has `title: null` (e.g. CLI-initiated runs).
 */
export function deriveSessionTitleFromMessages(messages: unknown[]): string | null {
  if (!Array.isArray(messages)) return null;
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const msg = raw as Record<string, unknown>;
    if (msg.role !== "user") continue;
    let text = "";
    if (typeof msg.content === "string") {
      text = msg.content;
    } else if (Array.isArray(msg.parts)) {
      text = msg.parts
        .map((p) => {
          if (p && typeof p === "object" && (p as Record<string, unknown>).type === "text") {
            return String((p as Record<string, unknown>).text ?? "");
          }
          return "";
        })
        .join(" ");
    } else if (Array.isArray(msg.content)) {
      text = msg.content
        .map((p) => {
          if (p && typeof p === "object" && typeof (p as Record<string, unknown>).text === "string") {
            return String((p as Record<string, unknown>).text);
          }
          return "";
        })
        .join(" ");
    }

    const cleaned = text.trim();
    if (!cleaned) continue;

    // Extract explicit brief fields if present (e.g. "品类：无糖气泡茶..." / "目标人群：...")
    const categoryMatch = /(?:品类|产品|方向)\s*[:：]\s*([^\n，。,；;（(]+)/u.exec(cleaned);
    const audienceMatch = /(?:目标人群|人群)\s*[:：]\s*([^\n，。,；;（(]+)/u.exec(cleaned);
    if (categoryMatch?.[1]) {
      const cat = categoryMatch[1].trim();
      const aud = audienceMatch?.[1]?.trim();
      if (aud) return `${cat} · ${aud}`.slice(0, 36);
      return cat.slice(0, 36);
    }

    // Extract natural-language product brief topic cleanly (e.g. "设计一款...的<无糖气泡茶新品>")
    const naturalProductMatch =
      /(?:设计|规划|研发|打造)一款(?:面向\s*([^的，。,]{2,18})的)?(?:[^的，。,]{0,24}的)?([^\n，。,；;]{2,14}?)(?:新品|零食|饮料|饮品)/u.exec(
        cleaned,
      );
    const priceMatch = /(\d+(?:\.\d+)?\s*[–—~-]\s*\d+(?:\.\d+)?\s*元|不超过\s*\d+\s*元)/u.exec(
      cleaned,
    );
    if (naturalProductMatch?.[2]) {
      const product = naturalProductMatch[2].trim();
      const price = priceMatch?.[1]?.replace(/\s+/gu, "") ?? "";
      return price ? `${product} · ${price} 新品立项` : `${product} · 新品立项`;
    }

    const firstLine = cleaned.split(/\r?\n/u).find((l) => l.trim().length > 0)?.trim() ?? cleaned;
    return firstLine.length > 48 ? `${firstLine.slice(0, 47)}…` : firstLine;
  }
  return null;
}
