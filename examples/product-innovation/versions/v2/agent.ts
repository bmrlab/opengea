import { defineAgent, webSearch } from "@gea-ai/agent-sdk";
import { instructions } from "./instructions.ts";

// GEA automatically discovers local skills under ./skills/*/SKILL.md
// and exposes them through the built-in `loadSkill` tool.
// v2 includes: skills/food-compliance-redlines/SKILL.md
export default defineAgent({
  name: "ProductInnovationV2",
  slug: "product-innovation-v2",
  description:
    "新品概念研发 Agent v2（证据与合规强化版）：强制 webSearch 一手 URL 溯源，并自动加载 ./skills/food-compliance-redlines/SKILL.md。",
  model: "creative-reasoning-1.5",
  computer: { enabled: false },
  instructions,
  tools: [webSearch()],
});
