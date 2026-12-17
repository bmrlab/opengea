import { defineWorker } from "@gea-ai/agent-sdk/worker";
import agent, { agentV1, agentV2, agentV3 } from "./agent.ts";

export default defineWorker({
  agents: {
    "product-innovation": agent,
    "product-innovation-v1": agentV1,
    "product-innovation-v2": agentV2,
    "product-innovation-v3": agentV3,
  },
});
