import { defineAgent, webSearch } from "@gea-ai/agent-sdk";
import { instructions } from "./instructions.ts";

export default defineAgent({
  name: "ProductInnovationV1",
  slug: "product-innovation-v1",
  description:
    "新品概念研发 Agent v1（朴素初版基线）：仅挂载内置 webSearch，无内部合规手册与便利店毛利测算。",
  model: "creative-reasoning-1.5",
  computer: { enabled: false },
  instructions,
  tools: [webSearch()],
});
