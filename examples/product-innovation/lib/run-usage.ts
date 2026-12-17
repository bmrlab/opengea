export interface CacheWriteByTtl {
  "5m"?: number | null;
  "1h"?: number | null;
}

export interface RunModelCallUsage {
  callId: string;
  runId: string;
  source: "agent" | "context" | string;
  label?: string;
  model: string;
  status: "completed" | "failed" | "aborted" | string;
  occurredAt: string;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    inputTokenDetails?: {
      noCacheTokens?: number | null;
      cacheReadTokens?: number | null;
      cacheWriteTokens?: number | null;
      cacheWriteByTtl?: CacheWriteByTtl | null;
    };
    outputTokenDetails?: {
      textTokens?: number | null;
      reasoningTokens?: number | null;
    };
  } | null;
}

export interface PromptCacheSummary {
  hasCacheMetrics: boolean;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  noCacheTokens: number;
  cacheWriteByTtl: {
    "5m": number;
    "1h": number;
  };
  /** cacheReadTokens / (cacheReadTokens + cacheWriteTokens + noCacheTokens), or null if denominator is 0 */
  cacheHitRate: number | null;
  textTokens: number;
  reasoningTokens: number;
}

export interface CompactionStreamEvent {
  id?: string;
  status: string;
  observedAt: string;
}

export interface RunUsageRecord {
  runId: string;
  sessionId?: string;
  capturedAt: string;
  usageComplete: boolean;
  totalUsage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
  promptCache: PromptCacheSummary;
  modelCalls: RunModelCallUsage[];
  compactionEvents: CompactionStreamEvent[];
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function summarizePromptCache(
  modelCalls: RunModelCallUsage[],
): PromptCacheSummary {
  let hasCacheMetrics = false;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let noCacheTokens = 0;
  let ttl5m = 0;
  let ttl1h = 0;
  let textTokens = 0;
  let reasoningTokens = 0;

  for (const call of modelCalls) {
    const inDetails = call.usage?.inputTokenDetails;
    if (inDetails) {
      const read = asFiniteNumber(inDetails.cacheReadTokens);
      const write = asFiniteNumber(inDetails.cacheWriteTokens);
      const noCache = asFiniteNumber(inDetails.noCacheTokens);
      if (read !== null) {
        hasCacheMetrics = true;
        cacheReadTokens += read;
      }
      if (write !== null) {
        hasCacheMetrics = true;
        cacheWriteTokens += write;
      }
      if (noCache !== null) {
        hasCacheMetrics = true;
        noCacheTokens += noCache;
      }
      const w5 = asFiniteNumber(inDetails.cacheWriteByTtl?.["5m"]);
      const w1 = asFiniteNumber(inDetails.cacheWriteByTtl?.["1h"]);
      if (w5 !== null) {
        hasCacheMetrics = true;
        ttl5m += w5;
      }
      if (w1 !== null) {
        hasCacheMetrics = true;
        ttl1h += w1;
      }
    }
    const outDetails = call.usage?.outputTokenDetails;
    if (outDetails) {
      const text = asFiniteNumber(outDetails.textTokens);
      const reasoning = asFiniteNumber(outDetails.reasoningTokens);
      if (text !== null) textTokens += text;
      if (reasoning !== null) reasoningTokens += reasoning;
    }
  }

  const cacheDenominator = cacheReadTokens + cacheWriteTokens + noCacheTokens;
  const cacheHitRate =
    hasCacheMetrics && cacheDenominator > 0
      ? cacheReadTokens / cacheDenominator
      : null;

  return {
    hasCacheMetrics,
    cacheReadTokens,
    cacheWriteTokens,
    noCacheTokens,
    cacheWriteByTtl: { "5m": ttl5m, "1h": ttl1h },
    cacheHitRate,
    textTokens,
    reasoningTokens,
  };
}

export function parseRunUsagePayload(
  raw: unknown,
  fallback: { runId?: string; sessionId?: string; compactionEvents?: CompactionStreamEvent[] } = {},
): RunUsageRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const runId =
    typeof data.runId === "string" && data.runId.length > 0
      ? data.runId
      : fallback.runId;
  if (!runId) return null;

  const rawCalls = Array.isArray(data.modelCalls) ? data.modelCalls : [];
  const modelCalls: RunModelCallUsage[] = rawCalls
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => {
      const usageRaw =
        item.usage && typeof item.usage === "object"
          ? (item.usage as Record<string, unknown>)
          : null;
      const inDet =
        usageRaw?.inputTokenDetails && typeof usageRaw.inputTokenDetails === "object"
          ? (usageRaw.inputTokenDetails as Record<string, unknown>)
          : undefined;
      const outDet =
        usageRaw?.outputTokenDetails && typeof usageRaw.outputTokenDetails === "object"
          ? (usageRaw.outputTokenDetails as Record<string, unknown>)
          : undefined;
      const ttlRaw =
        inDet?.cacheWriteByTtl && typeof inDet.cacheWriteByTtl === "object"
          ? (inDet.cacheWriteByTtl as Record<string, unknown>)
          : undefined;

      return {
        callId: typeof item.callId === "string" ? item.callId : `call_${idx + 1}`,
        runId: typeof item.runId === "string" ? item.runId : runId,
        source: typeof item.source === "string" ? item.source : "agent",
        label: typeof item.label === "string" ? item.label : undefined,
        model: typeof item.model === "string" ? item.model : "unknown",
        status: typeof item.status === "string" ? item.status : "completed",
        occurredAt:
          typeof item.occurredAt === "string"
            ? item.occurredAt
            : new Date().toISOString(),
        usage: usageRaw
          ? {
              inputTokens: asFiniteNumber(usageRaw.inputTokens),
              outputTokens: asFiniteNumber(usageRaw.outputTokens),
              totalTokens: asFiniteNumber(usageRaw.totalTokens),
              ...(inDet
                ? {
                    inputTokenDetails: {
                      noCacheTokens: asFiniteNumber(inDet.noCacheTokens),
                      cacheReadTokens: asFiniteNumber(inDet.cacheReadTokens),
                      cacheWriteTokens: asFiniteNumber(inDet.cacheWriteTokens),
                      ...(ttlRaw
                        ? {
                            cacheWriteByTtl: {
                              "5m": asFiniteNumber(ttlRaw["5m"]),
                              "1h": asFiniteNumber(ttlRaw["1h"]),
                            },
                          }
                        : {}),
                    },
                  }
                : {}),
              ...(outDet
                ? {
                    outputTokenDetails: {
                      textTokens: asFiniteNumber(outDet.textTokens),
                      reasoningTokens: asFiniteNumber(outDet.reasoningTokens),
                    },
                  }
                : {}),
            }
          : null,
      };
    });

  const rawTotal =
    data.totalUsage && typeof data.totalUsage === "object"
      ? (data.totalUsage as Record<string, unknown>)
      : null;

  let totalUsage: RunUsageRecord["totalUsage"] = rawTotal
    ? {
        inputTokens: asFiniteNumber(rawTotal.inputTokens),
        outputTokens: asFiniteNumber(rawTotal.outputTokens),
        totalTokens: asFiniteNumber(rawTotal.totalTokens),
      }
    : null;

  if (!totalUsage && modelCalls.length > 0) {
    let inSum = 0;
    let outSum = 0;
    let totSum = 0;
    let anyKnown = false;
    for (const c of modelCalls) {
      if (c.usage?.inputTokens != null) {
        inSum += c.usage.inputTokens;
        anyKnown = true;
      }
      if (c.usage?.outputTokens != null) {
        outSum += c.usage.outputTokens;
        anyKnown = true;
      }
      if (c.usage?.totalTokens != null) {
        totSum += c.usage.totalTokens;
        anyKnown = true;
      }
    }
    if (anyKnown) {
      totalUsage = {
        inputTokens: inSum,
        outputTokens: outSum,
        totalTokens: totSum || inSum + outSum,
      };
    }
  }

  return {
    runId,
    sessionId: fallback.sessionId,
    capturedAt: new Date().toISOString(),
    usageComplete: Boolean(data.usageComplete),
    totalUsage,
    promptCache: summarizePromptCache(modelCalls),
    modelCalls,
    compactionEvents: fallback.compactionEvents ?? [],
  };
}
