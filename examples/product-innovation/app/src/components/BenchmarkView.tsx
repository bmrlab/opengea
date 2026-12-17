import React from "react";
import type { PromptVersion } from "../../../instructions.ts";
import type {
  BenchmarkCellResult,
  BenchmarkEvolutionPayload,
} from "../../../lib/benchmark-evolution.ts";
import { judgmentByLabel } from "../../../lib/structured-annotation.ts";
import { formatDuration } from "../types.ts";

interface BenchmarkViewProps {
  data: BenchmarkEvolutionPayload | null;
  loading: boolean;
  onRefresh: () => void;
  onJumpToTrace: (version: PromptVersion, sessionId: string, runId?: string | null) => void;
  onRunCaseInChat: (version: PromptVersion, brief: string) => void;
}

const TOOL_SHORT_LABELS: Record<string, string> = {
  webSearch: "桌面研究",
  web_search: "桌面研究",
  web_fetch: "网页正文",
  loadSkill: "内部手册",
  bash: "Python测算",
  readFile: "读文档",
};

function CellCard({
  cell,
  brief,
  onJump,
  onRun,
}: {
  cell: BenchmarkCellResult;
  brief: string;
  onJump: () => void;
  onRun: () => void;
}) {
  if (cell.status === "not_run") {
    return (
      <div className="bm-cell bm-cell-empty">
        <span className="bm-cell-empty-label">尚未运行</span>
        <button
          type="button"
          className="btn-ghost btn-xs bm-cell-run-btn"
          onClick={onRun}
        >
          去运行 →
        </button>
      </div>
    );
  }

  const verdict = cell.verdictLabel ? judgmentByLabel(cell.verdictLabel) : null;
  const toneClass = verdict ? `tone-${verdict.tone}` : "tone-neutral";

  return (
    <button
      type="button"
      className={`bm-cell bm-cell-clickable ${toneClass}`}
      onClick={onJump}
      title={cell.note || `点击查看 ${cell.version} 的真实对话与 Trace`}
    >
      <div className="bm-cell-top">
        {cell.avgScorePct !== null && verdict ? (
          <span className={`bm-score-badge tone-${verdict.tone}`}>
            <span className="ann-summary-dot" />
            <strong>{cell.avgScorePct}%</strong>
            <span>{verdict.title}</span>
          </span>
        ) : (
          <span className="bm-score-badge tone-neutral">
            <span>已实跑 · 待标注</span>
          </span>
        )}
        {cell.durationMs !== null && (
          <span className="bm-cell-dur">{formatDuration(cell.durationMs)}</span>
        )}
      </div>

      {cell.toolsUsed.length > 0 && (
        <div className="bm-cell-tools">
          {cell.toolsUsed.slice(0, 4).map((t) => (
            <span key={t} className="bm-tool-chip">
              {TOOL_SHORT_LABELS[t] ?? t}
            </span>
          ))}
          {cell.spanCount !== null && (
            <span className="bm-span-chip">{cell.spanCount} spans</span>
          )}
        </div>
      )}

      {cell.note ? (
        <p className="bm-cell-note">{cell.note}</p>
      ) : (
        <p className="bm-cell-note bm-cell-note-muted">
          点击查看真实对话与 OTLP Trace →
        </p>
      )}
    </button>
  );
}

export function BenchmarkView({
  data,
  loading,
  onRefresh,
  onJumpToTrace,
  onRunCaseInChat,
}: BenchmarkViewProps) {
  if (loading && !data) {
    return (
      <div className="bm-shell">
        <div className="bm-loading">
          <div className="spinner" />
          <span>正在从 GEA Open API 聚合 Benchmark v1 → v2 → v3 真实评测数据...</span>
        </div>
      </div>
    );
  }

  const milestones = data?.milestones ?? [];
  const judges = data?.judges ?? [];
  const cases = data?.cases ?? [];
  const liveAdded = data?.liveAddedCases ?? [];
  const judgeLabelMap = new Map(judges.map((j) => [j.id, j.label]));

  return (
    <div className="bm-shell">
      <div className="bm-container">
        <header className="bm-header">
          <div>
            <div className="bm-kicker">
              GEA Benchmark Evolution · 真实 Trace 与云端标注驱动的回归评测集演进
            </div>
            <h1 className="bm-title">Benchmark 演进（v1 → v2 → v3）与真实版本对比矩阵</h1>
            <p className="bm-subtitle">
              Benchmark 不是静态一次写死的：每次通过真实 Trace 标注发现新盲区、点击「+ 加入 Benchmark」后，回归集与 Judge Rubric 随 Agent 同步进化。下方全部得分、耗时与工具轨迹均实时来自真实 GEA 运行与云端标注，零硬编码假分。
            </p>
          </div>
          <div className="bm-header-actions">
            <button
              type="button"
              className="btn-outline btn-xs"
              onClick={onRefresh}
              disabled={loading}
            >
              {loading ? "刷新中..." : "↻ 刷新实时数据"}
            </button>
          </div>
        </header>

        {/* Section 1: Benchmark v1 -> v2 -> v3 Evolution Timeline */}
        <section className="bm-section">
          <div className="bm-section-head">
            <h2>1. Benchmark 自身演进：v1 → v2 → v3</h2>
            <span className="bm-section-meta">
              同步发布至 GEA Cloud Benchmark（Workspace: {data?.workspace ?? "playground"}）
            </span>
          </div>

          <div className="bm-milestone-grid">
            {milestones.map((m, idx) => (
              <div key={m.version} className={`bm-milestone-card ver-${m.version}`}>
                <div className="bm-ms-top">
                  <span className="bm-ms-ver-pill">Benchmark {m.version}</span>
                  {m.cloudBenchmarkId ? (
                    m.cloudUrl ? (
                      <a
                        href={m.cloudUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="bm-cloud-pill"
                        title={`Cloud Benchmark ID: ${m.cloudBenchmarkId}`}
                      >
                        Cloud GEA ↗
                      </a>
                    ) : (
                      <span
                        className="bm-cloud-pill"
                        title={`Cloud Benchmark ID: ${m.cloudBenchmarkId}`}
                      >
                        已同步 Cloud GEA
                      </span>
                    )
                  ) : (
                    <span className="bm-cloud-pill is-local">本地基准定义</span>
                  )}
                </div>

                <h3 className="bm-ms-title">{m.title}</h3>
                <div className="bm-ms-sub">{m.subtitle}</div>
                <p className="bm-ms-why">{m.whyEvolved}</p>

                <div className="bm-ms-badges">
                  <div className="bm-ms-badge-row">
                    <span className="bm-ms-k">覆盖用例</span>
                    <strong>{m.caseCount} 条</strong>
                  </div>
                  <div className="bm-ms-badge-row">
                    <span className="bm-ms-k">Judge 维度</span>
                    <div className="bm-ms-chips">
                      {m.judgeIds.map((jid) => (
                        <span
                          key={jid}
                          className={`bm-judge-chip ${
                            m.newJudges.includes(jid) ? "is-new" : ""
                          }`}
                        >
                          {m.newJudges.includes(jid) ? "+ " : ""}
                          {judgeLabelMap.get(jid) ?? jid}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {idx < milestones.length - 1 && (
                  <span className="bm-ms-arrow" aria-hidden="true">
                    →
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Section 2: Real Case x Agent Version Evaluation Matrix */}
        <section className="bm-section">
          <div className="bm-section-head">
            <h2>2. 真实评测对比矩阵（Benchmark Case × Agent 版本）</h2>
            <span className="bm-section-meta">
              点击任意已评测单元格，立即跳回对应真实对话、Span 树与标注
            </span>
          </div>

          <div className="bm-matrix-wrap">
            <table className="bm-matrix-table">
              <thead>
                <tr>
                  <th className="bm-col-case">Benchmark 用例 &amp; 来源 / Rubric</th>
                  <th className="bm-col-ver">v1 朴素初版</th>
                  <th className="bm-col-ver">v2 证据强化</th>
                  <th className="bm-col-ver">v3 成熟版</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((row) => (
                  <tr key={row.caseKey}>
                    <td className="bm-case-cell">
                      <div className="bm-case-head">
                        <strong className="bm-case-title">{row.title}</strong>
                        <span className={`bm-origin-pill origin-${row.origin}`}>
                          {row.originLabel}
                        </span>
                      </div>
                      <p className="bm-case-brief">{row.brief}</p>
                      <div className="bm-case-judges">
                        {row.judgeIds.map((jid) => (
                          <span key={jid} className="bm-judge-chip">
                            {judgeLabelMap.get(jid) ?? jid}
                          </span>
                        ))}
                      </div>
                    </td>
                    {(["v1", "v2", "v3"] as const).map((ver) => {
                      const cell = row.results[ver];
                      return (
                        <td key={ver} className="bm-ver-td">
                          <CellCard
                            cell={cell}
                            brief={row.brief}
                            onJump={() => {
                              if (cell.sessionId) {
                                onJumpToTrace(ver, cell.sessionId, cell.runId);
                              }
                            }}
                            onRun={() => onRunCaseInChat(ver, row.brief)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Section 3: Live Cases Added via "+ 加入 Benchmark" in Trace Drawer */}
        <section className="bm-section">
          <div className="bm-section-head">
            <h2>3. 从 Trace 实时沉淀的新增回归用例（{liveAdded.length}）</h2>
            <span className="bm-section-meta">
              在右侧 Trace Drawer 点击「+ 加入 Benchmark」后立即持久化至此列表
            </span>
          </div>

          {liveAdded.length === 0 ? (
            <div className="bm-empty-live">
              当前暂无本次会话手动新沉淀的用例。可在「对话 &amp; Trace」中选中任意问题 Trace / Span，点击右上角 <strong>+ 加入 Benchmark</strong> 体验实时闭环沉淀。
            </div>
          ) : (
            <div className="bm-live-list">
              {liveAdded.map((item) => (
                <div key={item.id} className="bm-live-item">
                  <div className="bm-live-item-head">
                    <span className="bm-origin-pill origin-added_live">本次实时加入</span>
                    <strong>{item.title}</strong>
                    <code className="sap-span-chip">
                      {item.agentVersion}
                      {item.traceId ? ` · trace ${item.traceId.slice(0, 8)}` : ""}
                      {item.spanId ? ` · span ${item.spanId.slice(0, 8)}` : ""}
                    </code>
                    <span className="bm-live-time">
                      {new Date(item.addedAt).toLocaleString()}
                    </span>
                  </div>
                  {item.input && (
                    <p className="bm-live-input">输入：{item.input.slice(0, 220)}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
