/**
 * Bounded, flicker-free trace & annotation loader controller.
 * Keeps TraceDrawer deterministic and testable without infinite re-fetch loops.
 */

export const DEFAULT_TRACE_RETRY_DELAYS_MS = [1500, 3000, 5000] as const;

export interface TraceLoadAdapter<TTraceItem, TParsedTrace, TAnnotation, TContext> {
  listTracesByRunId: (runId: string) => Promise<{
    items: TTraceItem[];
    unsupportedStatus?: number;
  }>;
  getFullTrace: (traceId: string) => Promise<TParsedTrace>;
  listAnnotations: (traceId: string) => Promise<TAnnotation[]>;
  getAnnotationContext: (
    traceId: string,
    projectId?: string | null,
  ) => Promise<TContext | null>;
  extractTraceId: (item: TTraceItem) => string;
  extractSpanCount: (trace: TParsedTrace) => number;
  extractSourceProjectId: (trace: TParsedTrace) => string | null;
  sleep?: (ms: number) => Promise<void>;
}

export interface TraceLoadResult<TParsedTrace, TAnnotation, TContext> {
  status: "loaded" | "unsupported" | "pending_exhausted" | "cancelled";
  traceId: string | null;
  parsedTrace: TParsedTrace | null;
  annotations: TAnnotation[];
  annotationContext: TContext | null;
  unsupportedStatus?: number;
  attempts: number;
}

export async function loadTraceWithBoundedRetry<
  TTraceItem,
  TParsedTrace,
  TAnnotation,
  TContext,
>(options: {
  runId: string;
  knownTraceId?: string | null;
  projectId?: string | null;
  retryDelaysMs?: readonly number[];
  isCancelled?: () => boolean;
  adapter: TraceLoadAdapter<TTraceItem, TParsedTrace, TAnnotation, TContext>;
}): Promise<TraceLoadResult<TParsedTrace, TAnnotation, TContext>> {
  const {
    runId,
    knownTraceId,
    projectId,
    retryDelaysMs = DEFAULT_TRACE_RETRY_DELAYS_MS,
    isCancelled = () => false,
    adapter,
  } = options;
  const sleep =
    adapter.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let attempts = 0;
  let resolvedTraceId = knownTraceId ?? null;
  let lastParsedTrace: TParsedTrace | null = null;
  let lastAnnotations: TAnnotation[] = [];
  let lastContext: TContext | null = null;

  // 1 initial attempt + at most retryDelaysMs.length retries (default: 1 + 3 = 4 max attempts)
  const maxAttempts = 1 + retryDelaysMs.length;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (isCancelled()) {
      return {
        status: "cancelled",
        traceId: resolvedTraceId,
        parsedTrace: lastParsedTrace,
        annotations: lastAnnotations,
        annotationContext: lastContext,
        attempts,
      };
    }

    attempts += 1;

    if (!resolvedTraceId) {
      const listed = await adapter.listTracesByRunId(runId);
      if (isCancelled()) {
        return {
          status: "cancelled",
          traceId: null,
          parsedTrace: null,
          annotations: [],
          annotationContext: null,
          attempts,
        };
      }
      if (listed.unsupportedStatus) {
        return {
          status: "unsupported",
          traceId: null,
          parsedTrace: null,
          annotations: [],
          annotationContext: null,
          unsupportedStatus: listed.unsupportedStatus,
          attempts,
        };
      }
      if (listed.items.length > 0) {
        resolvedTraceId = adapter.extractTraceId(listed.items[0]!);
      }
    }

    if (resolvedTraceId) {
      const [fullTrace, anns] = await Promise.all([
        adapter.getFullTrace(resolvedTraceId),
        adapter.listAnnotations(resolvedTraceId).catch(() => [] as TAnnotation[]),
      ]);
      if (isCancelled()) {
        return {
          status: "cancelled",
          traceId: resolvedTraceId,
          parsedTrace: fullTrace,
          annotations: anns,
          annotationContext: null,
          attempts,
        };
      }

      lastParsedTrace = fullTrace;
      lastAnnotations = anns;
      const spanCount = adapter.extractSpanCount(fullTrace);

      if (spanCount > 0 || attempt === maxAttempts - 1) {
        const effectiveProjectId =
          adapter.extractSourceProjectId(fullTrace) || projectId || null;
        lastContext = await adapter
          .getAnnotationContext(resolvedTraceId, effectiveProjectId)
          .catch(() => null);
        if (isCancelled()) {
          return {
            status: "cancelled",
            traceId: resolvedTraceId,
            parsedTrace: lastParsedTrace,
            annotations: lastAnnotations,
            annotationContext: lastContext,
            attempts,
          };
        }
        return {
          status: "loaded",
          traceId: resolvedTraceId,
          parsedTrace: lastParsedTrace,
          annotations: lastAnnotations,
          annotationContext: lastContext,
          attempts,
        };
      }
    }

    // Bounded backoff wait before next attempt
    if (attempt < retryDelaysMs.length) {
      await sleep(retryDelaysMs[attempt]!);
    }
  }

  return {
    status: "pending_exhausted",
    traceId: resolvedTraceId,
    parsedTrace: lastParsedTrace,
    annotations: lastAnnotations,
    annotationContext: lastContext,
    attempts,
  };
}
