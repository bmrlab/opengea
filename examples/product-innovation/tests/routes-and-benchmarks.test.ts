import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { createStudioServer, EXAMPLE_DIR } from "../app/server.ts";
import { matchSessionByQuery, parseAppRoute } from "../app/src/routes.ts";

test("parseAppRoute and matchSessionByQuery support /v1, /v2, /v3, default / -> v3, and query matching", () => {
  assert.deepEqual(parseAppRoute("/", ""), {
    kind: "version",
    version: "v3",
    caseQuery: null,
    runIdQuery: null,
    sessionIdQuery: null,
  });
  assert.deepEqual(parseAppRoute("/v1", "?case=sparkling-tea"), {
    kind: "version",
    version: "v1",
    caseQuery: "sparkling-tea",
    runIdQuery: null,
    sessionIdQuery: null,
  });
  assert.deepEqual(parseAppRoute("/v2", "?sessionId=s-2&runId=r-2"), {
    kind: "version",
    version: "v2",
    caseQuery: null,
    runIdQuery: "r-2",
    sessionIdQuery: "s-2",
  });
  assert.deepEqual(parseAppRoute("/v3", "?case=protein-crisps"), {
    kind: "version",
    version: "v3",
    caseQuery: "protein-crisps",
    runIdQuery: null,
    sessionIdQuery: null,
  });

  const sessions = [
    { id: "s-tea", title: "无糖气泡茶 · 5.0–6.5 元便利店新品立项" },
    { id: "s-elec", title: "低糖电解质水 · 夏季通勤" },
    { id: "s-crisps", title: "办公高蛋白脆片 · ≤12 元工位零食" },
  ];
  assert.equal(
    matchSessionByQuery(sessions, { caseQuery: "protein-crisps" })?.id,
    "s-crisps",
  );
  assert.equal(
    matchSessionByQuery(sessions, { caseQuery: "electrolyte-water" })?.id,
    "s-elec",
  );
  assert.equal(
    matchSessionByQuery(sessions, { sessionIdQuery: "s-elec" })?.id,
    "s-elec",
  );
  assert.equal(matchSessionByQuery(sessions, {})?.id, "s-tea");
});

test("standalone versions/v1..v3 and benchmarks/v1..v3 binary 0-vs-1 judges exist and align", async () => {
  for (const rel of [
    "worker.ts",
    "versions/v1/agent.ts",
    "versions/v1/instructions.ts",
    "versions/v2/agent.ts",
    "versions/v2/skills/food-compliance-redlines/SKILL.md",
    "versions/v3/agent.ts",
    "versions/v3/skills/food-compliance-redlines/SKILL.md",
    "versions/v3/skills/cvs-channel-benchmarks/SKILL.md",
  ]) {
    assert.ok(
      existsSync(resolve(EXAMPLE_DIR, rel)),
      `Missing expected file: ${rel}`,
    );
  }

  for (const judgeRel of [
    "benchmarks/v1/judges/evidence-citation.judge.md",
    "benchmarks/v1/judges/basic-structure.judge.md",
    "benchmarks/v2/judges/food-compliance.judge.md",
    "benchmarks/v3/judges/cvs-unit-economics.judge.md",
  ]) {
    const content = await readFile(resolve(EXAMPLE_DIR, judgeRel), "utf8");
    assert.ok(
      content.includes("1 分") && content.includes("0 分"),
      `Judge rubric must specify explicit 1-point vs 0-point criteria: ${judgeRel}`,
    );
  }
});

test("Studio server serves React SPA on / and /v3 without any /slides redirect", async () => {
  const { server } = createStudioServer({
    geaBaseUrl: "http://127.0.0.1:9999",
    agentsApiUrl: "http://127.0.0.1:9999",
    oauthClientId: "test",
    oauthClientSecret: "test",
    oauthRedirectUri: "http://127.0.0.1:4321/api/auth/callback",
    workspace: "default",
    agentSlug: "product-innovation",
    agentEnvironment: "preview",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    for (const path of ["/", "/v1", "/v2", "/v3"]) {
      const res = await fetch(`${base}${path}`, { redirect: "manual" });
      assert.equal(res.status, 200, `Expected 200 on ${path}`);
      const html = await res.text();
      assert.ok(html.includes('<div id="root"></div>'));
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
