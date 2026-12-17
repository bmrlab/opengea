import { bash, defineAgent, webSearch } from "@gea-ai/agent-sdk";
import { localComputer } from "@gea-ai/agent-sdk/computer";
import {
  instructionsV1,
  instructionsV2,
  instructionsV3,
} from "./instructions.ts";

const complianceSkill = {
  type: "local" as const,
  path: "skills/food-compliance-redlines",
};

const cvsBenchmarkSkill = {
  type: "local" as const,
  path: "skills/cvs-channel-benchmarks",
};

const sandboxComputer = localComputer({
  mode: "sandbox",
  filesystem: { source: "local-project" },
  description:
    "Local sandbox computer for running Python quantitative CVS unit-economics and margin sensitivity modeling.",
});

export const agentV1 = defineAgent({
  name: "ProductInnovationV1",
  slug: "product-innovation-v1",
  description:
    "新品概念研发 Agent v1（朴素初版基线）：仅挂载内置 webSearch，无内部合规手册与渠道毛利建模，用于展示 Day-1 基线的真实表现。",
  model: "creative-reasoning-1.5",
  computer: { enabled: false },
  instructions: instructionsV1,
  tools: [webSearch()],
});

export const agentV2 = defineAgent({
  name: "ProductInnovationV2",
  slug: "product-innovation-v2",
  description:
    "新品概念研发 Agent v2（证据与合规强化版）：集成内置 webSearch 真实溯源与普通食品合规红线 Skill（loadSkill），消除编造引用与违禁宣称。",
  model: "creative-reasoning-1.5",
  computer: { enabled: false },
  instructions: instructionsV2,
  skills: [complianceSkill],
  tools: [webSearch()],
});

export const agentV3 = defineAgent({
  name: "ProductInnovationV3",
  slug: "product-innovation-v3",
  description:
    "新品概念研发 Agent v3（成熟版）：集成内置 webSearch 桌面研究、合规与便利店基准 Skill（loadSkill）及 GEA 沙箱 bash（python3 量化毛利测算）。",
  model: "creative-reasoning-1.5",
  toolOutputOffload: false,
  reasoningEffort: "low",
  computer: sandboxComputer,
  instructions: instructionsV3,
  skills: [complianceSkill, cvsBenchmarkSkill],
  tools: [webSearch(), bash()],
});

export default defineAgent({
  name: "ProductInnovation",
  slug: "product-innovation",
  description:
    "快消品新品概念研发 Agent（默认指向 v3 成熟版：内置 webSearch 桌面研究 → loadSkill 内部合规与便利店基准 → 沙箱 bash/python3 量化渠道毛利测算）。",
  model: "creative-reasoning-1.5",
  toolOutputOffload: false,
  reasoningEffort: "low",
  computer: sandboxComputer,
  instructions: instructionsV3,
  skills: [complianceSkill, cvsBenchmarkSkill],
  tools: [webSearch(), bash()],
});
