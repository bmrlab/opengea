import { bash, defineAgent, webSearch } from "@gea-ai/agent-sdk";
import { localComputer } from "@gea-ai/agent-sdk/computer";
import { instructions } from "./instructions.ts";

const sandboxComputer = localComputer({
  mode: "sandbox",
  filesystem: { source: "local-project" },
  description:
    "Local sandbox computer for running Python quantitative CVS unit-economics and margin sensitivity modeling.",
});

// GEA automatically discovers local skills under ./skills/*/SKILL.md
// v3 includes:
//   - skills/food-compliance-redlines/SKILL.md
//   - skills/cvs-channel-benchmarks/SKILL.md
export default defineAgent({
  name: "ProductInnovationV3",
  slug: "product-innovation-v3",
  description:
    "新品概念研发 Agent v3（成熟版）：集成 webSearch 桌面研究、双内部基准 Skill（loadSkill）及沙箱 bash（python3 量化毛利测算）。",
  model: "creative-reasoning-1.5",
  toolOutputOffload: false,
  reasoningEffort: "low",
  computer: sandboxComputer,
  instructions,
  tools: [webSearch(), bash()],
});
