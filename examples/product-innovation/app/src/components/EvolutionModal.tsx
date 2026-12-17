import React, { useEffect, useState } from "react";
import type { PromptVersion } from "../../../instructions.ts";
import type { EvolutionStoryPayload } from "../../../lib/evolution-story.ts";
import { formatDuration } from "../types.ts";

interface EvolutionModalProps {
  story: EvolutionStoryPayload;
  activeVersion: PromptVersion;
  onSelectVersion: (version: PromptVersion) => void;
  onUseHeroBrief: (brief: string) => void;
  onClose: () => void;
}

export function EvolutionModal({
  story,
  activeVersion,
  onSelectVersion,
  onUseHeroBrief,
  onClose,
}: EvolutionModalProps) {
  const [diffTab, setDiffTab] = useState<"v1ToV2" | "v2ToV3">("v2ToV3");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const activeDiff = story.diffs[diffTab];

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="v1 → v2 → v3 真实运行演进对比与 Prompt Diff"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="evolution-modal">
        <header className="evo-header">
          <div>
            <div className="evo-eyebrow">
              <span>主角 Case · {story.heroCase.title}</span>
              <span className="evo-source-pill">
                {story.remoteBenchmarks
                  ? `GEA Open API V1 实时汇总 + 远端 Benchmarks (${story.remoteBenchmarks.items.length})`
                  : story.sourceLabel}
              </span>
            </div>
            <h2 className="evo-title">
              真实运行对比：v1 朴素初版 → v2 证据强化 → v3 成熟版
            </h2>
          </div>
          <div className="evo-header-actions">
            <button
              type="button"
              className="btn-dark btn-xs"
              onClick={() => {
                onUseHeroBrief(story.heroCase.brief);
                onClose();
              }}
            >
              带入无糖气泡茶 Brief
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={onClose}
              aria-label="关闭演进对比"
            >
              ×
            </button>
          </div>
        </header>

        <div className="evo-scroll">
          {/* 3-Version Real Live Telemetry Scorecard Grid */}
          <section className="evo-cards-grid">
            {story.versions.map((item) => {
              const isCurrent = item.version === activeVersion;
              return (
                <div
                  key={item.version}
                  className={`evo-version-card ${isCurrent ? "is-current" : ""}`}
                >
                  <div className="evo-card-top">
                    <div>
                      <div className="evo-card-title">{item.label}</div>
                      <div className="evo-card-sub">{item.tagline}</div>
                    </div>
                    <div
                      className="evo-score-badge"
                      title="实时计算自该版本全部真实 Trace 标注的平均分"
                    >
                      {item.avgScorePct !== null ? (
                        <>
                          <span className="evo-score-num">{item.avgScorePct}</span>
                          <span className="evo-score-unit">/100</span>
                        </>
                      ) : (
                        <span className="evo-score-unit">待标注</span>
                      )}
                    </div>
                  </div>

                  <div className="evo-metrics-list">
                    <div className="evo-metric-row">
                      <span>真实对话 Sessions</span>
                      <strong>{item.sessionCount}</strong>
                    </div>
                    <div className="evo-metric-row">
                      <span>真实 OTel Traces</span>
                      <strong>{item.traceCount}</strong>
                    </div>
                    <div className="evo-metric-row">
                      <span>平均 Trace 耗时</span>
                      <strong>
                        {item.avgLatencyMs !== null
                          ? formatDuration(item.avgLatencyMs)
                          : "—"}
                      </strong>
                    </div>
                    <div className="evo-metric-row">
                      <span>真实持久化标注</span>
                      <strong>{item.annotationCount} 条</strong>
                    </div>
                    <div className="evo-metric-row">
                      <span>判定分布（合/改/严）</span>
                      <strong>
                        {item.passCount} / {item.warnCount} / {item.failCount}
                      </strong>
                    </div>
                  </div>

                  <div className="evo-ann-box">
                    <div className="evo-ann-heading">
                      来自 GEA Open API 的真实人工标注
                    </div>
                    {item.recentAnnotations.length === 0 ? (
                      <div className="evo-ann-quote">
                        <p>暂无已落库标注（运行对话后可在页面直接提交标注）。</p>
                      </div>
                    ) : (
                      item.recentAnnotations.slice(0, 2).map((ann, idx) => (
                        <div key={`${ann.traceId}-${idx}`} className="evo-ann-quote">
                          <span className="evo-ann-target">
                            {ann.target} · {ann.judgment}
                            {ann.tags.length > 0 ? ` · ${ann.tags.join("、")}` : ""}
                          </span>
                          <p>{ann.note || "（已记录结构化判定）"}</p>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="evo-card-footer">
                    <button
                      type="button"
                      className={isCurrent ? "btn-ghost btn-xs" : "btn-dark btn-xs"}
                      disabled={isCurrent}
                      onClick={() => {
                        onSelectVersion(item.version);
                        onClose();
                      }}
                    >
                      {isCurrent ? "当前激活版本" : `切换至 ${item.label}`}
                    </button>
                  </div>
                </div>
              );
            })}
          </section>

          {/* Real Computed Line-by-Line Prompt Diff from instructions.ts */}
          <section className="evo-diff-section">
            <div className="evo-diff-toolbar">
              <div className="evo-diff-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === "v1ToV2"}
                  className={`evo-diff-tab ${diffTab === "v1ToV2" ? "active" : ""}`}
                  onClick={() => setDiffTab("v1ToV2")}
                >
                  <span>v1 → v2 Diff</span>
                  <span className="diff-count-add">+{story.diffs.v1ToV2.addedCount}</span>
                  <span className="diff-count-del">-{story.diffs.v1ToV2.removedCount}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={diffTab === "v2ToV3"}
                  className={`evo-diff-tab ${diffTab === "v2ToV3" ? "active" : ""}`}
                  onClick={() => setDiffTab("v2ToV3")}
                >
                  <span>v2 → v3 Diff</span>
                  <span className="diff-count-add">+{story.diffs.v2ToV3.addedCount}</span>
                  <span className="diff-count-del">-{story.diffs.v2ToV3.removedCount}</span>
                </button>
              </div>
              <span className="evo-diff-caption">{activeDiff.title}</span>
            </div>

            <div className="evo-diff-viewer" role="region" aria-label="Prompt Diff">
              {activeDiff.lines.map((line, idx) => (
                <div key={idx} className={`diff-line diff-${line.type}`}>
                  <span className="diff-gutter">
                    {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
                  </span>
                  <span className="diff-text">{line.text || " "}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
