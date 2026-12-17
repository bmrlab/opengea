import type { RunUsageRecord } from "../../lib/run-usage.ts";
import type { GeaStoredMessage } from "./api.ts";

export interface UiToolCall {
  toolCallId: string;
  toolName: string;
  status: "running" | "done" | "error";
  inputText?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export interface UiCompactionEvent {
  id: string;
  status: string;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  runId?: string;
  text: string;
  reasoning: string;
  tools: UiToolCall[];
  compactions: UiCompactionEvent[];
  streaming?: boolean;
  error?: string;
  liveUsage?: RunUsageRecord | null;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms > 0 && ms < 1) return "<1ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = ((ms % 60_000) / 1000).toFixed(1);
  return `${mins}m ${secs}s`;
}

export function formatPercent(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return `${(rate * 100).toFixed(1)}%`;
}

export function storedMessagesToUiMessages(
  messages: GeaStoredMessage[],
  usageByRunId: Record<string, RunUsageRecord>,
): UiMessage[] {
  const out: UiMessage[] = [];
  for (const msg of messages) {
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const textParts: string[] = [];
    const reasoningParts: string[] = [];
    const toolsMap = new Map<string, UiToolCall>();
    const compactions: UiCompactionEvent[] = [];

    if (Array.isArray(msg.parts) && msg.parts.length > 0) {
      for (const part of msg.parts) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "text" && typeof part.text === "string") {
          textParts.push(part.text);
        } else if (part.type === "reasoning" && typeof part.text === "string") {
          reasoningParts.push(part.text);
        } else if (part.type === "data-context-compaction") {
          const status =
            typeof part.data?.status === "string" ? part.data.status : "completed";
          compactions.push({
            id: part.id ?? `cmp-${compactions.length + 1}`,
            status,
          });
        } else if (
          part.type === "dynamic-tool" ||
          part.type.startsWith("tool-")
        ) {
          const toolName =
            part.toolName ||
            (part.type.startsWith("tool-") && part.type !== "tool-invocation"
              ? part.type.slice(5)
              : "tool");
          const toolCallId =
            part.toolCallId || `${msg.id}-tool-${toolsMap.size + 1}`;
          const existing = toolsMap.get(toolCallId);
          const hasOutput =
            part.output !== undefined || part.result !== undefined;
          const isError =
            part.state === "output-error" || Boolean(part.errorText);
          toolsMap.set(toolCallId, {
            toolCallId,
            toolName: existing?.toolName || toolName,
            status: isError
              ? "error"
              : hasOutput || part.state === "output-available"
                ? "done"
                : "running",
            input: part.input ?? part.args ?? existing?.input,
            output: part.output ?? part.result ?? existing?.output,
            errorText: part.errorText ?? existing?.errorText,
          });
        }
      }
    } else if (typeof msg.content === "string") {
      textParts.push(msg.content);
    }

    const runId = msg.run_id ?? undefined;
    out.push({
      id: msg.id,
      role: msg.role,
      runId,
      text: textParts.join("\n"),
      reasoning: reasoningParts.join("\n"),
      tools: [...toolsMap.values()],
      compactions,
      liveUsage: runId ? (usageByRunId[runId] ?? null) : null,
    });
  }
  return out;
}
