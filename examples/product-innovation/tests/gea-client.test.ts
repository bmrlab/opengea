import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGeaAnnotationPayloads,
  buildGeaTraceUrl,
  GeaOpenApiClient,
  geaTraceAnnotationSetBodySchema,
} from "../lib/gea-client.ts";

const TRACE_ID = "0123456789abcdef0123456789abcdef";
const SPAN_ID = "0123456789abcdef";
const UUID_1 = "00000000-0000-4000-8000-000000000001";
const UUID_2 = "00000000-0000-4000-8000-000000000002";

test("GEA annotation payload builder conforms strictly to GEA /api/v1/traces/{trace_id}/annotations contract", () => {
  const payloads = buildGeaAnnotationPayloads({
    spanId: SPAN_ID,
    targetScope: "step",
    targetId: "plan_research",
    verdict: "fail",
    score: 2,
    failureTags: ["missing_constraint", "weak_critique"],
    correction: "Missed the <= 5 RMB retail price ceiling constraint.",
  });

  assert.equal(payloads.length, 4);
  for (const body of payloads) {
    assert.doesNotThrow(() => geaTraceAnnotationSetBodySchema.parse(body));
  }

  // Verify kebab-case keys (GEA regex: ^[a-z0-9]+(-[a-z0-9]+)*$)
  assert.deepEqual(payloads[0], {
    span_id: SPAN_ID,
    key: "step-plan-research-pass",
    value: false,
  });
  assert.deepEqual(payloads[1], {
    span_id: SPAN_ID,
    key: "step-plan-research-score",
    value: 2,
  });
  assert.deepEqual(payloads[2], {
    span_id: SPAN_ID,
    key: "step-plan-research-failure-modes",
    value: "missing_constraint,weak_critique",
  });
  assert.deepEqual(payloads[3], {
    span_id: SPAN_ID,
    kind: "correction",
    value: "Missed the <= 5 RMB retail price ceiling constraint.",
  });

  // Reject snake_case keys and dual span_id + artifact_id targets
  assert.throws(() =>
    geaTraceAnnotationSetBodySchema.parse({
      key: "invalid_snake_case",
      value: 1,
    }),
  );
  assert.throws(() =>
    geaTraceAnnotationSetBodySchema.parse({
      span_id: SPAN_ID,
      artifact_id: UUID_1,
      key: "valid-key",
      value: 1,
    }),
  );
});

test("GeaOpenApiClient sends exact /api/v1 paths, query params, Bearer auth, and handles pagination", async () => {
  const calls: Array<{
    url: string;
    method: string;
    auth: string | null;
    hasXUserId: boolean;
    body?: unknown;
  }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      auth: headers.get("authorization"),
      hasXUserId: headers.has("x-user-id"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });

    if (url.includes(`/api/v1/traces/${TRACE_ID}/annotations`) && init?.method === "PUT") {
      return new Response(
        JSON.stringify({
          object: "builder.trace_annotation",
          id: UUID_1,
          trace_id: TRACE_ID,
          span_id: SPAN_ID,
          artifact_id: null,
          key: "overall-pass",
          schema_id: null,
          kind: null,
          value: false,
          created_by_user_id: UUID_2,
          created_by_user_name: "Reviewer",
          created_at: "2026-12-10T10:00:00.000Z",
          updated_at: "2026-12-10T10:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url.includes("/api/v1/traces?") || url.endsWith("/api/v1/traces")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              traceId: TRACE_ID,
              workspaceId: UUID_1,
              origin: "dev",
              agentId: UUID_2,
              runId: UUID_1,
              environment: "preview",
              sourceProjectId: UUID_1,
              executions: [],
            },
          ],
          next_cursor: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (url.includes("/api/v1/annotations")) {
      const parsed = new URL(url);
      const cursor = parsed.searchParams.get("cursor");
      return new Response(
        JSON.stringify({
          items: [
            {
              trace_id: TRACE_ID,
              workspace_id: UUID_1,
              agent_id: UUID_2,
              origin: "eval",
              name: "ProductInnovation",
              started_at: "2026-12-10T10:00:00.000Z",
              ended_at: "2026-12-10T10:00:05.000Z",
              annotated_at: "2026-12-10T10:05:00.000Z",
              executions: [],
              annotations: [
                {
                  id: UUID_1,
                  span_id: SPAN_ID,
                  artifact_id: null,
                  span_name: "tool:plan_research",
                  key: null,
                  kind: "correction",
                  value: cursor ? "Page 2 correction" : "Page 1 correction",
                  author: { id: UUID_2, name: "Reviewer" },
                  created_at: "2026-12-10T10:05:00.000Z",
                  updated_at: "2026-12-10T10:05:00.000Z",
                },
              ],
            },
          ],
          next_cursor: cursor ? null : "cursor_page_2",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found" } }), {
      status: 404,
    });
  };

  const client = new GeaOpenApiClient({
    apiBaseUrl: "https://musegea.example",
    apiKey: "gea_test_personal_key",
    workspace: "innovation-ws",
    fetchImpl: mockFetch,
  });

  const traces = await client.listTraces({ origin: "dev", limit: 10 });
  assert.equal(traces.items.length, 1);
  assert.equal(traces.items[0].traceId, TRACE_ID);

  const saved = await client.setTraceAnnotation(TRACE_ID, {
    span_id: SPAN_ID,
    key: "overall-pass",
    value: false,
  });
  assert.equal(saved.object, "builder.trace_annotation");

  const exported = await client.exportWorkspaceAnnotations({ includeIo: true });
  assert.equal(exported.length, 2, "should follow next_cursor pagination");

  // Verify every call used Bearer auth, workspace query param, and never x-user-id
  for (const call of calls) {
    assert.equal(call.auth, "Bearer gea_test_personal_key");
    assert.equal(call.hasXUserId, false);
    assert.ok(call.url.includes("workspace=innovation-ws"));
  }
  assert.equal(
    calls[1].url,
    `https://musegea.example/api/v1/traces/${TRACE_ID}/annotations?workspace=innovation-ws`,
  );
  assert.equal(calls[1].method, "PUT");
});

test("buildGeaTraceUrl generates exact GEA Agent Builder deep link", () => {
  const url = buildGeaTraceUrl({
    appUrl: "https://musegea.com/",
    workspaceSlug: "fmcg-lab",
    projectId: UUID_1,
    traceId: TRACE_ID,
    tab: "traces",
  });
  assert.equal(
    url,
    `https://musegea.com/builder/fmcg-lab/projects/${UUID_1}?tab=traces&otelTraceId=${TRACE_ID}`,
  );
});
