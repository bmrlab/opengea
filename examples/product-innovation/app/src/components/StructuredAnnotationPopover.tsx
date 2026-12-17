import React, { useEffect, useState } from "react";
import {
  EXPECTED_BEHAVIOR_PLACEHOLDER,
  JUDGMENT_OPTIONS,
  TUNING_DIMENSION_CHIPS,
  judgmentByLabel,
  type AnnotationTargetRef,
  type JudgmentLabel,
  type StructuredAnnotationDraft,
  type StructuredAnnotationRecord,
} from "../../../lib/structured-annotation.ts";

export interface StructuredAnnotationPopoverProps {
  target: AnnotationTargetRef;
  existing?: StructuredAnnotationRecord | null;
  onSave: (draft: StructuredAnnotationDraft) => Promise<void>;
  onDelete?: (annotationIds: string[]) => Promise<void>;
  onClose: () => void;
}

export function StructuredAnnotationPopover({
  target,
  existing,
  onSave,
  onDelete,
  onClose,
}: StructuredAnnotationPopoverProps) {
  const [label, setLabel] = useState<JudgmentLabel>(
    existing?.label ?? "needs_improvement",
  );
  const [tags, setTags] = useState<string[]>(existing?.tags ?? []);
  const [note, setNote] = useState<string>(existing?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync draft when switching target or existing record updates
  useEffect(() => {
    setLabel(existing?.label ?? "needs_improvement");
    setTags(existing?.tags ?? []);
    setNote(existing?.note ?? "");
    setError(null);
  }, [
    target.kind,
    target.spanId,
    target.toolName,
    existing?.updatedAt,
    existing?.label,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const toggleTag = (chipLabel: string) => {
    setTags((prev) =>
      prev.includes(chipLabel)
        ? prev.filter((t) => t !== chipLabel)
        : [...prev, chipLabel],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || deleting) return;
    setSaving(true);
    setError(null);
    try {
      const opt = judgmentByLabel(label);
      await onSave({
        label: opt.label,
        score: opt.score,
        tags,
        note: note.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!existing?.annotationIds.length || !onDelete || saving || deleting) {
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await onDelete(existing.annotationIds);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const targetTitle =
    target.kind === "tool"
      ? `工具调用 · ${target.toolName ?? "step"}`
      : "整轮回复";

  return (
    <div
      className="structured-ann-popover"
      role="dialog"
      aria-label={`标注 ${targetTitle}`}
    >
      <div className="sap-header">
        <div className="sap-target">
          <span className="sap-target-label">{targetTitle}</span>
          {target.spanId && (
            <code className="sap-span-chip" title={`span_id: ${target.spanId}`}>
              span {target.spanId.slice(0, 8)}
            </code>
          )}
        </div>
        <button
          type="button"
          className="btn-icon sap-close"
          onClick={onClose}
          aria-label="关闭标注面板"
        >
          ×
        </button>
      </div>

      <form className="sap-form" onSubmit={handleSubmit}>
        <div
          className="sap-segmented"
          role="radiogroup"
          aria-label="质量判定"
        >
          {JUDGMENT_OPTIONS.map((opt) => {
            const active = label === opt.label;
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={active}
                className={`sap-seg-btn seg-${opt.tone} ${active ? "active" : ""}`}
                onClick={() => setLabel(opt.label)}
              >
                <span className="sap-seg-dot" />
                <span>{opt.title}</span>
              </button>
            );
          })}
        </div>

        <div className="sap-section">
          <div className="sap-chips" role="group" aria-label="调优问题维度">
            {TUNING_DIMENSION_CHIPS.map((chip) => {
              const selected = tags.includes(chip.label);
              return (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={selected}
                  className={`sap-chip ${selected ? "selected" : ""}`}
                  onClick={() => toggleTag(chip.label)}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>

        <textarea
          className="sap-textarea"
          rows={2}
          placeholder={EXPECTED_BEHAVIOR_PLACEHOLDER}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />

        {error && <div className="ann-notice ann-notice-err">{error}</div>}

        <div className="sap-footer">
          {existing && onDelete ? (
            <button
              type="button"
              className="btn-danger-ghost btn-xs"
              onClick={() => void handleDelete()}
              disabled={saving || deleting}
            >
              {deleting ? "删除中..." : "删除标注"}
            </button>
          ) : (
            <span className="sap-hint">写入 GEA Open API V1</span>
          )}
          <div className="sap-actions">
            <button
              type="button"
              className="btn-ghost btn-xs"
              onClick={onClose}
              disabled={saving || deleting}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn-primary btn-xs"
              disabled={saving || deleting}
            >
              {saving ? "保存中..." : existing ? "更新标注" : "保存标注"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
