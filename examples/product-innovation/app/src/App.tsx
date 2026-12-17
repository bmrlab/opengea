import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PromptVersion } from "../../instructions.ts";
import type { BenchmarkEvolutionPayload } from "../../lib/benchmark-evolution.ts";
import type { RunUsageRecord } from "../../lib/run-usage.ts";
import {
  buildStructuredAnnotationBodies,
  type AnnotationTargetRef,
  type StructuredAnnotationDraft,
} from "../../lib/structured-annotation.ts";
import { loadTraceWithBoundedRetry } from "../../lib/trace-loader.ts";
import type { ParsedTrace } from "../../lib/trace-parser.ts";
import {
  ApiError,
  cancelRun,
  createSession,
  deleteTraceAnnotation,
  getAllRunUsage,
  getAnnotationContext,
  getAuthSession,
  getBenchmarkEvolution,
  getFullTrace,
  getOAuthLoginUrl,
  listSessionMessages,
  listSessions,
  listTraceAnnotations,
  listTraces,
  listTracesForRunOnce,
  logoutSession,
  resolveVersionedAgents,
  streamSessionRun,
  updateSessionWorkspace,
  upsertTraceAnnotation,
  type AuthSessionInfo,
  type ConfiguredAgentResolution,
  type GeaAgentItem,
  type GeaAnnotationItem,
  type GeaSessionItem,
  type GeaTraceListItem,
  type VersionedAgentSlot,
} from "./api.ts";
import { BenchmarkView } from "./components/BenchmarkView.tsx";
import { ChatStage } from "./components/ChatStage.tsx";
import { SetupGate } from "./components/SetupGate.tsx";
import { SignInGate } from "./components/SignInGate.tsx";
import { TraceDrawer } from "./components/TraceDrawer.tsx";
import {
  matchSessionByQuery,
  parseAppRoute,
  VERSION_BADGES,
  type AppRoute,
} from "./routes.ts";
import { storedMessagesToUiMessages, type UiMessage } from "./types.ts";

function formatBackendPillLabel(sess: AuthSessionInfo): string {
  try {
    const parsed = new URL(sess.agentsApiUrl);
    const hostLabel = sess.isLocalBackend
      ? `local :${parsed.port || "8788"}`
      : parsed.host;
    return sess.workspace ? `${hostLabel} · ${sess.workspace}` : hostLabel;
  } catch {
    return sess.workspace || sess.agentsApiUrl;
  }
}

interface PendingPrefill {
  id: number;
  version: PromptVersion;
  prompt: string;
}

interface VersionStudioProps {
  version: PromptVersion;
  caseQuery: string | null;
  runIdQuery: string | null;
  sessionIdQuery: string | null;
  pendingPrefill: PendingPrefill | null;
  onConsumePendingPrefill: (id: number) => void;
  onSchedulePrefill: (targetVersion: PromptVersion, prompt: string) => void;
  onNavigate: (to: string) => void;
}

function VersionStudio({
  version,
  caseQuery,
  runIdQuery,
  sessionIdQuery,
  pendingPrefill,
  onConsumePendingPrefill,
  onSchedulePrefill,
  onNavigate,
}: VersionStudioProps) {
  const [authSession, setAuthSession] = useState<AuthSessionInfo | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authErrorDesc, setAuthErrorDesc] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [signingOut, setSigningOut] = useState(false);

  const [editingWorkspace, setEditingWorkspace] = useState(false);
  const [workspaceDraft, setWorkspaceDraft] = useState("");

  const [appAgent, setAppAgent] = useState<GeaAgentItem | null>(null);
  const [versionSlots, setVersionSlots] = useState<VersionedAgentSlot[]>([]);
  const [agentConfigIssue, setAgentConfigIssue] =
    useState<ConfiguredAgentResolution | null>(null);
  const [activeView, setActiveView] = useState<"chat" | "benchmark">("chat");
  const [benchmarkData, setBenchmarkData] =
    useState<BenchmarkEvolutionPayload | null>(null);
  const [benchmarkLoading, setBenchmarkLoading] = useState(false);
  const [prefillPrompt, setPrefillPrompt] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const [sessions, setSessions] = useState<GeaSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [isLoadingSession, setIsLoadingSession] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [usageByRunId, setUsageByRunId] = useState<Record<string, RunUsageRecord>>({});
  const [tracesByRunId, setTracesByRunId] = useState<Record<string, GeaTraceListItem>>({});
  const [parsedTracesByTraceId, setParsedTracesByTraceId] = useState<
    Record<string, ParsedTrace>
  >({});
  const [annotationsByTraceId, setAnnotationsByTraceId] = useState<
    Record<string, GeaAnnotationItem[]>
  >({});

  const [drawerRunId, setDrawerRunId] = useState<string | null>(null);
  const [focusedSpanId, setFocusedSpanId] = useState<string | null>(null);
  const [drawerWidth, setDrawerWidth] = useState(600);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const streamAbortRef = useRef<AbortController | null>(null);
  const tracesByRunIdRef = useRef(tracesByRunId);
  tracesByRunIdRef.current = tracesByRunId;

  const badge = VERSION_BADGES[version];

  // Consume any cross-version Benchmark prefill scheduled before remounting into this version
  useEffect(() => {
    if (pendingPrefill) {
      setPrefillPrompt({ id: pendingPrefill.id, text: pendingPrefill.prompt });
      setActiveView("chat");
      onConsumePendingPrefill(pendingPrefill.id);
    }
  }, [pendingPrefill, onConsumePendingPrefill]);

  // Capture any OAuth callback error params on mount and clean the URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("auth_error");
    const desc = params.get("auth_error_description");
    if (err) {
      setAuthError(err);
      setAuthErrorDesc(desc);
      params.delete("auth_error");
      params.delete("auth_error_description");
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`;
      window.history.replaceState({}, "", nextUrl);
    }
  }, []);

  const handlePossibleAuthFailure = useCallback((err: unknown): boolean => {
    if (err instanceof ApiError && err.status === 401) {
      setAuthSession((prev) =>
        prev ? { ...prev, authenticated: false, user: null } : prev,
      );
      setAuthError("session_expired");
      setAuthErrorDesc(err.message || "Your GEA session expired. Please sign in again.");
      setMessages([]);
      setSessions([]);
      setAppAgent(null);
      setAgentConfigIssue(null);
      setActiveSessionId(null);
      setDrawerRunId(null);
      setFocusedSpanId(null);
      return true;
    }
    return false;
  }, []);

  const loadSessionConversation = useCallback(
    async (
      session: GeaSessionItem,
      agentIdOverride?: string | null,
      options?: { autoOpenTrace?: boolean; preferredRunId?: string | null },
    ) => {
      setActiveSessionId(session.id);
      setErrorBanner(null);
      setIsLoadingSession(true);
      setDrawerRunId(null);
      setFocusedSpanId(null);

      try {
        const [storedMessages, sessionTraces, freshUsage] = await Promise.all([
          listSessionMessages(session.id),
          listTraces({
            agentId: agentIdOverride ?? undefined,
            sessionId: session.id,
            limit: 50,
          }).catch(() => []),
          getAllRunUsage(),
        ]);
        setUsageByRunId(freshUsage);

        const traceMap: Record<string, GeaTraceListItem> = {};
        for (const item of sessionTraces) {
          const rid = item.runId ?? item.executions?.[0]?.runId;
          if (rid) traceMap[rid] = item;
        }
        setTracesByRunId((prev) => ({ ...prev, ...traceMap }));

        const uiMsgs = storedMessagesToUiMessages(storedMessages, freshUsage);
        setMessages(uiMsgs);

        if (options?.preferredRunId) {
          setDrawerRunId(options.preferredRunId);
        } else if (options?.autoOpenTrace) {
          for (let i = uiMsgs.length - 1; i >= 0; i -= 1) {
            if (uiMsgs[i]?.role === "assistant" && uiMsgs[i]?.runId) {
              setDrawerRunId(uiMsgs[i]!.runId!);
              break;
            }
          }
        }

        const uniqueTraceIds = [
          ...new Set(Object.values(traceMap).map((t) => t.traceId)),
        ].slice(0, 8);
        void Promise.all(
          uniqueTraceIds.map(async (tid) => {
            const [anns, full] = await Promise.all([
              listTraceAnnotations(tid).catch(() => null),
              getFullTrace(tid).catch(() => null),
            ]);
            if (anns) {
              setAnnotationsByTraceId((prev) => ({ ...prev, [tid]: anns }));
            }
            if (full) {
              setParsedTracesByTraceId((prev) => ({ ...prev, [tid]: full }));
            }
          }),
        );
      } catch (err) {
        if (!handlePossibleAuthFailure(err)) {
          setErrorBanner(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setIsLoadingSession(false);
      }
    },
    [handlePossibleAuthFailure],
  );

  const hydrateAppData = useCallback(
    async (sess: AuthSessionInfo) => {
      const envArg = sess.isLocalBackend ? undefined : sess.agentEnvironment;
      const [versionRes, storedUsage] = await Promise.all([
        resolveVersionedAgents(),
        getAllRunUsage(),
      ]);
      setUsageByRunId(storedUsage);

      setVersionSlots(versionRes.versions);

      if (!versionRes.found) {
        setAppAgent(null);
        setAgentConfigIssue({
          found: false,
          endpoint: versionRes.endpoint,
          environment: versionRes.environment,
          expectedSlug: versionRes.expectedSlug,
          expectedId: versionRes.expectedId,
          isLocalBackend: versionRes.isLocalBackend,
          availableAgents: versionRes.availableAgents,
          error: versionRes.error,
        });
        setSessions([]);
        return;
      }

      const exactSlot = versionRes.versions.find(
        (s) => s.version === version && s.found && s.agent,
      );

      if (!exactSlot?.agent) {
        // Never masquerade another version's agent under this version's badge or benchmark attribution
        const expectedForVersion =
          versionRes.versions.find((s) => s.version === version)?.expectedSlug ??
          `${versionRes.expectedSlug}-${version}`;
        setAppAgent(null);
        setAgentConfigIssue({
          found: false,
          endpoint: versionRes.endpoint,
          environment: versionRes.environment,
          expectedSlug: expectedForVersion,
          expectedId: versionRes.expectedId,
          isLocalBackend: versionRes.isLocalBackend,
          availableAgents: versionRes.availableAgents,
          error: {
            code: "VERSION_AGENT_NOT_FOUND",
            message: `Agent "${expectedForVersion}" is not deployed in this workspace. Switch to an available version instead of falling back.`,
          },
        });
        setSessions([]);
        return;
      }

      const chosenAgent = exactSlot.agent;
      setAppAgent(chosenAgent);
      setAgentConfigIssue(null);
      const sessionList = await listSessions(chosenAgent.id, envArg);
      setSessions(sessionList);

      const initialSession = matchSessionByQuery(sessionList, {
        caseQuery,
        sessionIdQuery,
        runIdQuery,
      });
      if (initialSession) {
        await loadSessionConversation(initialSession, chosenAgent.id, {
          autoOpenTrace: true,
          preferredRunId: runIdQuery,
        });
      }
    },
    [version, caseQuery, sessionIdQuery, runIdQuery, loadSessionConversation],
  );

  const refreshBenchmarks = useCallback(async () => {
    setBenchmarkLoading(true);
    try {
      const data = await getBenchmarkEvolution();
      setBenchmarkData(data);
    } finally {
      setBenchmarkLoading(false);
    }
  }, []);

  const openBenchmarkView = useCallback(() => {
    setActiveView("benchmark");
    void refreshBenchmarks();
  }, [refreshBenchmarks]);

  const loadSessionAndInit = useCallback(async () => {
    setBootError(null);
    try {
      const sess = await getAuthSession();
      setAuthSession(sess);
      setWorkspaceDraft(sess.workspace ?? "");
      if (!sess.configured || !sess.authenticated) return;

      await hydrateAppData(sess);
    } catch (err) {
      if (!handlePossibleAuthFailure(err)) {
        setBootError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [hydrateAppData, handlePossibleAuthFailure]);

  useEffect(() => {
    void loadSessionAndInit();
  }, [loadSessionAndInit]);

  const refreshSessions = useCallback(async () => {
    if (!authSession || !appAgent) return;
    try {
      const envArg = authSession.isLocalBackend
        ? undefined
        : authSession.agentEnvironment;
      const list = await listSessions(appAgent.id, envArg);
      setSessions(list);
    } catch (err) {
      if (!handlePossibleAuthFailure(err)) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
  }, [authSession, appAgent, handlePossibleAuthFailure]);

  const handleTraceResolved = useCallback(
    (rid: string, tid: string, parsed?: ParsedTrace) => {
      setTracesByRunId((prev) =>
        prev[rid]?.traceId === tid ? prev : { ...prev, [rid]: { traceId: tid, runId: rid } },
      );
      if (parsed) {
        setParsedTracesByTraceId((prev) =>
          prev[tid] === parsed ? prev : { ...prev, [tid]: parsed },
        );
      }
    },
    [],
  );

  const handleAnnotationsChange = useCallback(
    (tid: string, items: GeaAnnotationItem[]) => {
      setAnnotationsByTraceId((prev) => ({ ...prev, [tid]: items }));
    },
    [],
  );

  const hydrateRunTraceOnce = useCallback(
    async (runId: string, knownTraceId?: string | null) => {
      const result = await loadTraceWithBoundedRetry({
        runId,
        knownTraceId: knownTraceId ?? tracesByRunIdRef.current[runId]?.traceId ?? null,
        projectId: authSession?.projectId,
        retryDelaysMs: [1500, 3000, 5000],
        adapter: {
          listTracesByRunId: listTracesForRunOnce,
          getFullTrace,
          listAnnotations: listTraceAnnotations,
          getAnnotationContext,
          extractTraceId: (item) => item.traceId,
          extractSpanCount: (t) => t.summary.spanCount,
          extractSourceProjectId: (t) => t.summary.sourceProjectId,
        },
      });
      if (result.status === "loaded" && result.traceId && result.parsedTrace) {
        handleTraceResolved(runId, result.traceId, result.parsedTrace);
        handleAnnotationsChange(result.traceId, result.annotations);
        return result.traceId;
      }
      return result.traceId;
    },
    [authSession?.projectId, handleTraceResolved, handleAnnotationsChange],
  );

  const ensureTraceIdForRun = useCallback(
    async (runId: string): Promise<string> => {
      const existing = tracesByRunIdRef.current[runId]?.traceId;
      if (existing) return existing;
      const resolved = await hydrateRunTraceOnce(runId, null);
      if (!resolved) {
        throw new Error(
          "当前 Run 尚未生成云端 OTLP Trace（或当前后端未开放 /api/v1/traces），暂无法写入云端标注。",
        );
      }
      return resolved;
    },
    [hydrateRunTraceOnce],
  );

  const handleSaveStructuredAnnotation = useCallback(
    async (
      runId: string,
      target: AnnotationTargetRef,
      draft: StructuredAnnotationDraft,
    ) => {
      const tid = await ensureTraceIdForRun(runId);
      const bodies = buildStructuredAnnotationBodies(draft, target);
      for (const body of bodies) {
        await upsertTraceAnnotation(tid, body);
      }
      const refreshed = await listTraceAnnotations(tid);
      handleAnnotationsChange(tid, refreshed);
    },
    [ensureTraceIdForRun, handleAnnotationsChange],
  );

  const handleDeleteAnnotations = useCallback(
    async (runId: string, annotationIds: string[]) => {
      const tid = await ensureTraceIdForRun(runId);
      for (const annotationId of annotationIds) {
        await deleteTraceAnnotation(tid, annotationId);
      }
      const idSet = new Set(annotationIds);
      setAnnotationsByTraceId((prev) => ({
        ...prev,
        [tid]: (prev[tid] ?? []).filter((a) => !idSet.has(a.id)),
      }));
    },
    [ensureTraceIdForRun],
  );

  const handleInspectRun = useCallback((runId: string, spanId?: string) => {
    setDrawerRunId(runId);
    setFocusedSpanId(spanId ?? null);
  }, []);

  const handleSignOut = async () => {
    if (isStreaming || signingOut) return;
    setSigningOut(true);
    try {
      await logoutSession();
    } catch {
      // Clear client state even if revoke endpoint failed
    } finally {
      setSigningOut(false);
      setAuthSession((prev) =>
        prev ? { ...prev, authenticated: false, user: null } : prev,
      );
      setAppAgent(null);
      setAgentConfigIssue(null);
      setSessions([]);
      setMessages([]);
      setActiveSessionId(null);
      setDrawerRunId(null);
      setFocusedSpanId(null);
      setErrorBanner(null);
    }
  };

  const handleSwitchWorkspace = () => {
    if (isStreaming) return;
    window.location.assign(getOAuthLoginUrl({ switchWorkspace: true }));
  };

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authSession) return;
    try {
      const nextWs = workspaceDraft.trim() || null;
      const updated = await updateSessionWorkspace(nextWs);
      const nextSession: AuthSessionInfo = {
        ...authSession,
        workspace: updated.workspace,
      };
      setAuthSession(nextSession);
      setEditingWorkspace(false);
      setActiveSessionId(null);
      setMessages([]);
      setDrawerRunId(null);
      setFocusedSpanId(null);
      setErrorBanner(null);
      await hydrateAppData(nextSession);
    } catch (err) {
      if (!handlePossibleAuthFailure(err)) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleNewChat = () => {
    if (isStreaming) return;
    setActiveSessionId(null);
    setMessages([]);
    setDrawerRunId(null);
    setFocusedSpanId(null);
    setErrorBanner(null);
  };

  const handleSelectSession = async (session: GeaSessionItem) => {
    if (isStreaming) return;
    await loadSessionConversation(session, appAgent?.id, {
      autoOpenTrace: true,
    });
  };

  const handleSendMessage = async (text: string) => {
    if (!appAgent || !authSession || isStreaming) return;
    setErrorBanner(null);

    const userMsgId = `user-${crypto.randomUUID()}`;
    const assistantMsgId = `asst-${crypto.randomUUID()}`;

    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: "user",
        text,
        reasoning: "",
        tools: [],
        compactions: [],
      },
      {
        id: assistantMsgId,
        role: "assistant",
        text: "",
        reasoning: "",
        tools: [],
        compactions: [],
        streaming: true,
      },
    ]);

    setIsStreaming(true);
    setActiveRunId(null);
    const abortController = new AbortController();
    streamAbortRef.current = abortController;

    try {
      let sessionId = activeSessionId;
      if (!sessionId) {
        const created = await createSession({
          agent_id: appAgent.id,
          environment: authSession.isLocalBackend
            ? undefined
            : authSession.agentEnvironment,
          title: text.slice(0, 60),
        });
        sessionId = created.id;
        setActiveSessionId(sessionId);
        setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
      }

      const updateAssistant = (updater: (msg: UiMessage) => UiMessage) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
        );
      };

      const runCallbacks = {
        onRunIdentity: ({ runId }: { runId?: string }) => {
          if (runId) {
            setActiveRunId(runId);
            updateAssistant((m) => ({ ...m, runId }));
          }
        },
        onTextDelta: (delta: string) => {
          updateAssistant((m) => ({ ...m, text: m.text + delta }));
        },
        onReasoningDelta: (delta: string) => {
          updateAssistant((m) => ({ ...m, reasoning: m.reasoning + delta }));
        },
        onToolStart: ({ toolCallId, toolName }: { toolCallId: string; toolName: string }) => {
          updateAssistant((m) => {
            if (m.tools.some((t) => t.toolCallId === toolCallId)) return m;
            return {
              ...m,
              tools: [
                ...m.tools,
                { toolCallId, toolName, status: "running", inputText: "" },
              ],
            };
          });
        },
        onToolInput: ({
          toolCallId,
          toolName,
          input,
          inputDelta,
        }: {
          toolCallId: string;
          toolName?: string;
          input?: unknown;
          inputDelta?: string;
        }) => {
          updateAssistant((m) => {
            const idx = m.tools.findIndex((t) => t.toolCallId === toolCallId);
            if (idx < 0) {
              return {
                ...m,
                tools: [
                  ...m.tools,
                  {
                    toolCallId,
                    toolName: toolName ?? "tool",
                    status: "running",
                    input,
                    inputText: inputDelta ?? "",
                  },
                ],
              };
            }
            const nextTools = [...m.tools];
            const existing = nextTools[idx]!;
            nextTools[idx] = {
              ...existing,
              toolName: toolName ?? existing.toolName,
              input: input !== undefined ? input : existing.input,
              inputText: inputDelta
                ? `${existing.inputText ?? ""}${inputDelta}`
                : existing.inputText,
            };
            return { ...m, tools: nextTools };
          });
        },
        onToolOutput: ({
          toolCallId,
          output,
          errorText,
        }: {
          toolCallId: string;
          output?: unknown;
          errorText?: string;
        }) => {
          updateAssistant((m) => ({
            ...m,
            tools: m.tools.map((t) =>
              t.toolCallId === toolCallId
                ? {
                    ...t,
                    status: errorText ? "error" : "done",
                    output: output !== undefined ? output : t.output,
                    errorText: errorText ?? t.errorText,
                  }
                : t,
            ),
          }));
        },
        onCompaction: ({ id, status }: { id?: string; status: string }) => {
          updateAssistant((m) => ({
            ...m,
            compactions: [
              ...m.compactions,
              { id: id ?? `cmp-${m.compactions.length + 1}`, status },
            ],
          }));
        },
        onRunUsage: (usage: RunUsageRecord) => {
          setUsageByRunId((prev) => ({ ...prev, [usage.runId]: usage }));
          updateAssistant((m) => ({
            ...m,
            runId: m.runId ?? usage.runId,
            liveUsage: usage,
          }));
        },
        onError: (errMsg: string) => {
          updateAssistant((m) => ({ ...m, error: errMsg }));
        },
      };

      let result;
      try {
        result = await streamSessionRun(
          sessionId,
          text,
          runCallbacks,
          abortController.signal,
        );
      } catch (streamErr) {
        if (
          activeSessionId &&
          streamErr instanceof ApiError &&
          streamErr.status === 404
        ) {
          const fresh = await createSession({
            agent_id: appAgent.id,
            environment: authSession.isLocalBackend
              ? undefined
              : authSession.agentEnvironment,
            title: text.slice(0, 60),
          });
          sessionId = fresh.id;
          setActiveSessionId(sessionId);
          setSessions((prev) => [fresh, ...prev.filter((s) => s.id !== fresh.id)]);
          result = await streamSessionRun(
            sessionId,
            text,
            runCallbacks,
            abortController.signal,
          );
        } else {
          throw streamErr;
        }
      }

      const finishedRunId = result.runId;
      updateAssistant((m) => ({
        ...m,
        runId: m.runId ?? finishedRunId,
        streaming: false,
        tools: m.tools.map((t) =>
          t.status === "running" ? { ...t, status: "done" } : t,
        ),
      }));

      void refreshSessions();
      if (finishedRunId) {
        void hydrateRunTraceOnce(finishedRunId);
      }
    } catch (err) {
      if (handlePossibleAuthFailure(err)) return;
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      const message = isAbort
        ? "Run stopped."
        : err instanceof Error
          ? err.message
          : String(err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                streaming: false,
                error: isAbort ? undefined : message,
              }
            : m,
        ),
      );
      if (!isAbort) setErrorBanner(message);
    } finally {
      streamAbortRef.current = null;
      setIsStreaming(false);
      setActiveRunId(null);
    }
  };

  const handleStopStream = async () => {
    const rid = activeRunId;
    streamAbortRef.current?.abort();
    if (rid) {
      try {
        await cancelRun(rid);
      } catch {
        // Ignore if already finished
      }
    }
  };

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = drawerWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(980, Math.max(420, startW + (startX - ev.clientX)));
      setDrawerWidth(next);
      setDrawerExpanded(next >= 780);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const latestRunId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant" && messages[i]?.runId) {
        return messages[i]!.runId!;
      }
    }
    return null;
  }, [messages]);

  const drawerMessageIndex = useMemo(
    () =>
      drawerRunId
        ? messages.findIndex(
            (m) => m.role === "assistant" && m.runId === drawerRunId,
          )
        : -1,
    [drawerRunId, messages],
  );
  const drawerMessage =
    drawerMessageIndex >= 0 ? (messages[drawerMessageIndex] ?? null) : null;
  const drawerUserPrompt = useMemo(() => {
    if (drawerMessageIndex > 0) {
      for (let i = drawerMessageIndex - 1; i >= 0; i -= 1) {
        if (messages[i]?.role === "user") return messages[i]!.text;
      }
    }
    if (drawerRunId) {
      const sameRunUser = messages.find(
        (m) => m.role === "user" && m.runId === drawerRunId,
      );
      if (sameRunUser) return sameRunUser.text;
    }
    return null;
  }, [drawerMessageIndex, drawerRunId, messages]);

  const drawerTraceId = drawerRunId ? (tracesByRunId[drawerRunId]?.traceId ?? null) : null;
  const drawerSharedAnnotations = drawerTraceId
    ? annotationsByTraceId[drawerTraceId]
    : undefined;

  if (bootError) {
    return (
      <div className="setup-shell">
        <div className="setup-card">
          <div className="setup-badge">Connection Error</div>
          <h1 className="setup-title">Could not reach local Studio BFF</h1>
          <p className="setup-subtitle">{bootError}</p>
          <button
            type="button"
            className="btn-primary"
            onClick={() => void loadSessionAndInit()}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!authSession) {
    return (
      <div className="setup-shell">
        <div className="spinner" />
      </div>
    );
  }

  if (!authSession.configured) {
    return <SetupGate session={authSession} onRetry={loadSessionAndInit} />;
  }

  if (!authSession.authenticated) {
    return (
      <SignInGate
        session={authSession}
        authError={authError}
        authErrorDescription={authErrorDesc}
        onDismissError={() => {
          setAuthError(null);
          setAuthErrorDesc(null);
        }}
      />
    );
  }

  const userDisplay =
    authSession.user?.name ||
    authSession.user?.email ||
    authSession.user?.sub?.slice(0, 8) ||
    "GEA User";
  const userInitial = userDisplay.slice(0, 1).toUpperCase();
  const backendPill = formatBackendPillLabel(authSession);

  return (
    <div className="studio-layout">
      <aside className={`sidebar ${sidebarOpen ? "open" : "collapsed"}`}>
        <div className="sidebar-top">
          <div className="brand-mark">
            <span className="brand-dot" />
            <span className="brand-name">Product Innovation</span>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setSidebarOpen(false)}
            title="Collapse sidebar"
          >
            ⇤
          </button>
        </div>

        <div className="sidebar-controls">
          <button
            type="button"
            className="btn-new-chat"
            onClick={handleNewChat}
            disabled={isStreaming}
          >
            + New Chat
          </button>
        </div>

        <div className="session-list-header">
          <span>Sessions</span>
          <button
            type="button"
            className="btn-ghost btn-xs"
            onClick={() => void refreshSessions()}
            title="Refresh sessions"
          >
            ↻
          </button>
        </div>

        <nav className="session-list" aria-label="Chat sessions">
          {sessions.length === 0 ? (
            <div className="session-empty">No sessions yet. Send a message to start.</div>
          ) : (
            sessions.map((session) => (
              <button
                key={session.id}
                type="button"
                className={`session-item ${
                  activeSessionId === session.id ? "active" : ""
                }`}
                onClick={() => void handleSelectSession(session)}
                disabled={isStreaming}
              >
                <span className="session-title">
                  {session.title?.trim() || `Session ${session.id.slice(0, 8)}`}
                </span>
                {session.updated_at && (
                  <span className="session-time">
                    {new Date(session.updated_at).toLocaleDateString()}
                  </span>
                )}
              </button>
            ))
          )}
        </nav>

        <div className="sidebar-footer">
          {authSession.workspaceBound ? (
            <div className="env-pill" title={authSession.agentsApiUrl}>
              <span className="live-dot" />
              <span>{backendPill}</span>
            </div>
          ) : editingWorkspace ? (
            <form className="ws-form" onSubmit={handleSaveWorkspace}>
              <input
                type="text"
                className="ws-input"
                placeholder="workspace slug"
                value={workspaceDraft}
                onChange={(e) => setWorkspaceDraft(e.target.value)}
                autoFocus
              />
              <button type="submit" className="btn-primary btn-xs">
                Save
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => setEditingWorkspace(false)}
              >
                ×
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="env-pill env-pill-btn"
              title={`Connected to ${authSession.agentsApiUrl}. Click to set workspace slug.`}
              onClick={() => {
                setWorkspaceDraft(authSession.workspace ?? "");
                setEditingWorkspace(true);
              }}
            >
              <span className="live-dot" />
              <span>{backendPill}</span>
            </button>
          )}
        </div>
      </aside>

      <div className="center-column">
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && (
              <button
                type="button"
                className="btn-icon"
                onClick={() => setSidebarOpen(true)}
                title="Expand sidebar"
              >
                ⇥
              </button>
            )}
            <nav className="version-nav" aria-label="Agent versions" style={{ display: "inline-flex", gap: 4 }}>
              {(["v1", "v2", "v3"] as const).map((ver) => {
                const slot = versionSlots.find((s) => s.version === ver);
                const unavailable = Boolean(slot && !slot.found);
                return (
                  <button
                    key={ver}
                    type="button"
                    className={`btn-ghost btn-xs${ver === version ? " active" : ""}`}
                    onClick={() => {
                      setActiveView("chat");
                      onNavigate(`/${ver}`);
                    }}
                    disabled={isStreaming || unavailable}
                    title={
                      unavailable
                        ? `${slot?.expectedSlug ?? ver} 未部署`
                        : VERSION_BADGES[ver].description
                    }
                  >
                    {ver}
                  </button>
                );
              })}
            </nav>
            <div
              className={`version-pinned-badge ver-${version}`}
              title={badge.description}
            >
              <span className="version-pinned-dot" />
              <span>{badge.badgeText}</span>
            </div>
            <button
              type="button"
              className={`btn-ghost btn-xs${activeView === "benchmark" ? " active" : ""}`}
              onClick={() => {
                if (activeView === "benchmark") {
                  setActiveView("chat");
                } else {
                  openBenchmarkView();
                }
              }}
              disabled={isStreaming}
            >
              {activeView === "benchmark" ? "返回对话" : "Benchmark"}
            </button>
          </div>

          <div className="topbar-right">
            {(authSession.workspace || authSession.workspaceName) && (
              <span
                className="ws-topbar-pill"
                title={
                  authSession.workspaceBound
                    ? "Bound via GEA OAuth workspace selection"
                    : "Active workspace slug"
                }
              >
                Workspace:{" "}
                <strong>{authSession.workspaceName || authSession.workspace}</strong>
              </span>
            )}
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={handleSwitchWorkspace}
              disabled={isStreaming}
              title="Re-authorize via GEA OAuth to pick another Workspace"
            >
              Switch workspace
            </button>
            <div
              className="user-pill"
              title={authSession.user?.email ?? userDisplay}
            >
              <span className="user-avatar">{userInitial}</span>
              <span className="user-label">{userDisplay}</span>
            </div>
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={() => void handleSignOut()}
              disabled={isStreaming || signingOut}
            >
              {signingOut ? "Signing out..." : "Sign out"}
            </button>
            <button
              type="button"
              className={`btn-ghost btn-xs ${drawerRunId ? "active" : ""}`}
              onClick={() => {
                if (drawerRunId) {
                  setDrawerRunId(null);
                  setFocusedSpanId(null);
                } else if (latestRunId) {
                  setDrawerRunId(latestRunId);
                  setFocusedSpanId(null);
                }
              }}
              disabled={!drawerRunId && !latestRunId}
              title={
                latestRunId
                  ? "Toggle Trace & Annotation drawer"
                  : "Send a message to inspect its Trace & Annotation"
              }
            >
              {drawerRunId ? "Hide Trace" : "Trace & Annotation"}
            </button>
          </div>
        </header>

        {activeView === "benchmark" ? (
          <BenchmarkView
            data={benchmarkData}
            loading={benchmarkLoading}
            onRefresh={() => void refreshBenchmarks()}
            onJumpToTrace={(targetVersion, sessionId, runId) => {
              setActiveView("chat");
              const qs = new URLSearchParams({ sessionId });
              if (runId) qs.set("runId", runId);
              onNavigate(`/${targetVersion}?${qs.toString()}`);
            }}
            onRunCaseInChat={(targetVersion, brief) => {
              if (targetVersion === version) {
                setPrefillPrompt({ id: Date.now(), text: brief });
                setActiveView("chat");
              } else {
                onSchedulePrefill(targetVersion, brief);
                setActiveView("chat");
                onNavigate(`/${targetVersion}`);
              }
            }}
          />
        ) : (
        <div className="workspace-split">
          <ChatStage
            messages={messages}
            selectedAgent={appAgent}
            activeVersionLabel={badge.shortTitle}
            agentConfigIssue={agentConfigIssue}
            activeSessionTitle={activeSession?.title ?? null}
            prefillPrompt={prefillPrompt}
            isStreaming={isStreaming}
            isLoadingSession={isLoadingSession}
            activeRunId={activeRunId}
            selectedTraceRunId={drawerRunId}
            tracesByRunId={tracesByRunId}
            parsedTracesByTraceId={parsedTracesByTraceId}
            annotationsByTraceId={annotationsByTraceId}
            errorBanner={errorBanner}
            onDismissError={() => setErrorBanner(null)}
            onRetryAgentResolution={() => hydrateAppData(authSession)}
            onSendMessage={handleSendMessage}
            onStopStream={handleStopStream}
            onInspectRun={handleInspectRun}
            onSaveStructuredAnnotation={handleSaveStructuredAnnotation}
            onDeleteAnnotations={handleDeleteAnnotations}
          />

          {drawerRunId && (
            <>
              <div
                className="drawer-resizer"
                onMouseDown={handleResizeStart}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize trace drawer"
              />
              <TraceDrawer
                config={authSession}
                runId={drawerRunId}
                activeVersion={version}
                userPromptText={drawerUserPrompt}
                assistantReplyText={drawerMessage?.text ?? null}
                initialTraceId={drawerTraceId}
                focusedSpanId={focusedSpanId}
                liveUsage={usageByRunId[drawerRunId] ?? null}
                liveTools={drawerMessage?.tools ?? []}
                sharedAnnotations={drawerSharedAnnotations}
                width={drawerWidth}
                isExpanded={drawerExpanded}
                onToggleExpand={() => {
                  setDrawerExpanded((prev) => {
                    const next = !prev;
                    setDrawerWidth(next ? 880 : 600);
                    return next;
                  });
                }}
                onClose={() => {
                  setDrawerRunId(null);
                  setFocusedSpanId(null);
                }}
                onTraceResolved={handleTraceResolved}
                onAnnotationsChange={handleAnnotationsChange}
                liveAddedBenchmarks={benchmarkData?.liveAddedCases}
                onBenchmarkAdded={() => void refreshBenchmarks()}
                onOpenBenchmark={openBenchmarkView}
              />
            </>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseAppRoute(window.location.pathname, window.location.search),
  );
  const [pendingPrefill, setPendingPrefill] = useState<PendingPrefill | null>(
    null,
  );

  useEffect(() => {
    const cleanPath = window.location.pathname.replace(/\/+$/u, "") || "/";
    if (cleanPath !== "/v1" && cleanPath !== "/v2" && cleanPath !== "/v3") {
      window.history.replaceState({}, "", `/v3${window.location.search}${window.location.hash || ""}`);
      setRoute(parseAppRoute("/v3", window.location.search));
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseAppRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((to: string) => {
    const url = new URL(to, window.location.origin);
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setRoute(parseAppRoute(url.pathname, url.search));
  }, []);

  const handleSchedulePrefill = useCallback(
    (targetVersion: PromptVersion, prompt: string) => {
      setPendingPrefill({ id: Date.now(), version: targetVersion, prompt });
    },
    [],
  );

  const handleConsumePendingPrefill = useCallback((id: number) => {
    setPendingPrefill((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const activePendingPrefill =
    pendingPrefill && pendingPrefill.version === route.version
      ? pendingPrefill
      : null;

  return (
    <VersionStudio
      key={`${route.version}-${route.caseQuery ?? ""}-${route.sessionIdQuery ?? ""}-${route.runIdQuery ?? ""}`}
      version={route.version}
      caseQuery={route.caseQuery}
      runIdQuery={route.runIdQuery}
      sessionIdQuery={route.sessionIdQuery}
      pendingPrefill={activePendingPrefill}
      onConsumePendingPrefill={handleConsumePendingPrefill}
      onSchedulePrefill={handleSchedulePrefill}
      onNavigate={navigate}
    />
  );
}
