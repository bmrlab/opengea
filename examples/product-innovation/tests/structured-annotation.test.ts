import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { traceAnnotationSetBodySchema } from "@gea-ai/contract/trace-annotation-http-api";
import {
  EXPECTED_BEHAVIOR_PLACEHOLDER,
  JUDGMENT_OPTIONS,
  TUNING_DIMENSION_CHIPS,
  buildStructuredAnnotationBodies,
  findStructuredReviewForMessage,
  findStructuredReviewForToolStep,
  formatStructuredReviewValue,
  formatStructuredSummaryPill,
  groupTraceAnnotations,
  parseStructuredReviewValue,
  type RawTraceAnnotation,
} from "../lib/structured-annotation.ts";
import { EXAMPLE_DIR } from "../app/server.ts";

test("3-level judgment options map to exact scores (1 / 0.5 / 0) and labels", () => {
  assert.deepEqual(
    JUDGMENT_OPTIONS.map((o) => ({
      title: o.title,
      label: o.label,
      score: o.score,
    })),
    [
      { title: "合格", label: "pass", score: 1 },
      { title: "待改进", label: "needs_improvement", score: 0.5 },
      { title: "严重问题", label: "fail", score: 0 },
    ],
  );
  assert.equal(TUNING_DIMENSION_CHIPS.length, 6);
  assert.equal(
    EXPECTED_BEHAVIOR_PLACEHOLDER,
    "写下期望表现或改法（将直接作为 Coding Agent 自动调优依据）...",
  );
});

test("buildStructuredAnnotationBodies produces 100% @gea-ai/contract V1-valid payloads for both whole-turn and span_id tool-step", () => {
  const wholeBodies = buildStructuredAnnotationBodies(
    {
      label: "needs_improvement",
      score: 0.5,
      tags: ["证据不足/编造", "洞察空泛"],
      note: "请补充便利店 6-8 元竞品真实价格带与渠道访谈证据。",
    },
    { kind: "message" },
  );
  assert.equal(wholeBodies.length, 2);
  for (const body of wholeBodies) {
    // Must pass strict Zod contract from @gea-ai/contract without throwing
    const parsed = traceAnnotationSetBodySchema.parse(body);
    assert.ok(parsed);
    assert.equal(body.span_id, undefined);
  }
  assert.deepEqual(wholeBodies[0], { key: "review-score", value: 0.5 });

  const spanId = "3333333333333333";
  const toolBodies = buildStructuredAnnotationBodies(
    {
      label: "fail",
      score: 0,
      tags: ["违背硬约束", "工具调用偏差"],
      note: "webSearch 未检索便利店低糖乌龙茶竞品定价，直接编造了市占率。",
    },
    { kind: "tool", toolName: "webSearch", spanId },
  );
  assert.equal(toolBodies.length, 2);
  for (const body of toolBodies) {
    const parsed = traceAnnotationSetBodySchema.parse(body);
    assert.ok(parsed);
    assert.equal(body.span_id, spanId);
  }
  assert.deepEqual(toolBodies[0], {
    span_id: spanId,
    key: "review-score",
    value: 0,
  });

  // Unhydrated tool step fallback (no span_id yet) also satisfies strict V1 schema
  const fallbackBodies = buildStructuredAnnotationBodies(
    {
      label: "pass",
      score: 1,
      tags: [],
      note: "",
    },
    { kind: "tool", toolName: "plan_research", spanId: null },
  );
  assert.equal(fallbackBodies.length, 2);
  for (const body of fallbackBodies) {
    traceAnnotationSetBodySchema.parse(body);
  }
  assert.equal(fallbackBodies[0]?.key, "step-plan-research-score");
  assert.equal(fallbackBodies[1]?.key, "step-plan-research-feedback");
});

test("formatStructuredReviewValue + parseStructuredReviewValue + groupTraceAnnotations round-trip cleanly", () => {
  const formatted = formatStructuredReviewValue({
    label: "needs_improvement",
    score: 0.5,
    tags: ["证据不足/编造", "洞察空泛"],
    note: "补充具体便利店货架价格对比\n并标明证据来源 ID。",
  });
  const parsed = parseStructuredReviewValue(formatted);
  assert.ok(parsed);
  assert.equal(parsed.label, "needs_improvement");
  assert.equal(parsed.score, 0.5);
  assert.deepEqual(parsed.tags, ["证据不足/编造", "洞察空泛"]);
  assert.equal(parsed.note, "补充具体便利店货架价格对比\n并标明证据来源 ID。");

  const spanId = "3333333333333333";
  const rawItems: RawTraceAnnotation[] = [
    {
      id: "ann-msg-score",
      trace_id: "t1",
      span_id: null,
      key: "review-score",
      kind: null,
      value: 0.5,
      created_by_user_name: "Alice",
      updated_at: "2026-12-15T11:00:00.000Z",
    },
    {
      id: "ann-msg-fb",
      trace_id: "t1",
      span_id: null,
      key: "review-feedback",
      kind: null,
      value: formatted,
      created_by_user_name: "Alice",
      updated_at: "2026-12-15T11:00:01.000Z",
    },
    {
      id: "ann-step-score",
      trace_id: "t1",
      span_id: spanId,
      key: "review-score",
      kind: null,
      value: 1,
      created_by_user_name: "Alice",
      updated_at: "2026-12-15T11:01:00.000Z",
    },
    {
      id: "ann-step-fb",
      trace_id: "t1",
      span_id: spanId,
      key: "review-feedback",
      kind: null,
      value: formatStructuredReviewValue({
        label: "pass",
        score: 1,
        tags: [],
        note: "硬约束拆解清晰完整",
      }),
      created_by_user_name: "Alice",
      updated_at: "2026-12-15T11:01:01.000Z",
    },
    {
      id: "ann-legacy",
      trace_id: "t1",
      span_id: null,
      key: null,
      kind: "correction",
      value: "External platform comment",
      created_by_user_name: "Reviewer",
      updated_at: "2026-12-15T11:02:00.000Z",
    },
  ];

  const grouped = groupTraceAnnotations(rawItems, { [spanId]: "plan_research" });
  assert.equal(grouped.structured.length, 2);
  assert.equal(grouped.other.length, 1);
  assert.equal(grouped.other[0]?.id, "ann-legacy");

  const msgReview = findStructuredReviewForMessage(grouped.structured);
  assert.ok(msgReview);
  assert.equal(msgReview.label, "needs_improvement");
  assert.equal(msgReview.score, 0.5);
  assert.deepEqual(msgReview.annotationIds.sort(), ["ann-msg-fb", "ann-msg-score"]);
  assert.deepEqual(formatStructuredSummaryPill(msgReview), {
    text: "待改进 · 证据不足/编造 +1",
    tone: "warn",
  });

  const stepReview = findStructuredReviewForToolStep(
    grouped.structured,
    "plan_research",
    spanId,
  );
  assert.ok(stepReview);
  assert.equal(stepReview.label, "pass");
  assert.equal(stepReview.toolName, "plan_research");
  assert.equal(stepReview.spanId, spanId);
  assert.deepEqual(formatStructuredSummaryPill(stepReview), {
    text: "合格 · 硬约束拆解清晰完整",
    tone: "pass",
  });
});

test("UI contract: single hover-triggered 标注 entry point, zero 👍/👎 split buttons, unified popover in ChatStage and TraceDrawer", async () => {
  const [chatSrc, drawerSrc, cssSrc] = await Promise.all([
    readFile(resolve(EXAMPLE_DIR, "app/src/components/ChatStage.tsx"), "utf8"),
    readFile(resolve(EXAMPLE_DIR, "app/src/components/TraceDrawer.tsx"), "utf8"),
    readFile(resolve(EXAMPLE_DIR, "app/src/styles.css"), "utf8"),
  ]);

  assert.equal(chatSrc.includes("👍 满意"), false, "must remove 👍 满意 button");
  assert.equal(chatSrc.includes("👎 有问题"), false, "must remove 👎 有问题 button");
  assert.equal(chatSrc.includes("👍 步骤合格"), false, "must remove step thumbs button");
  assert.ok(
    chatSrc.includes("hover-annotate-btn"),
    "ChatStage must use hover-triggered annotate trigger",
  );
  assert.ok(
    chatSrc.includes("StructuredAnnotationPopover"),
    "ChatStage must render unified StructuredAnnotationPopover",
  );
  assert.ok(
    drawerSrc.includes("StructuredAnnotationPopover"),
    "TraceDrawer must reuse unified StructuredAnnotationPopover",
  );
  assert.equal(
    drawerSrc.includes("Correction / Comment") || drawerSrc.includes("Tag / Score"),
    false,
    "TraceDrawer must not duplicate competing 3-tab raw annotation form",
  );
  assert.ok(
    cssSrc.includes(".hover-annotate-btn") &&
      cssSrc.includes(".msg-row-assistant:hover") &&
      cssSrc.includes(".tool-card:hover"),
    "CSS must reveal .hover-annotate-btn on hover/focus-within for both messages and tool cards",
  );
});
