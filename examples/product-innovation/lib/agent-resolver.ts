/**
 * Strict business-agent resolver for 12-Factor GEA apps.
 * Never silently falls back to an unrelated agent (like GEA-Chat) when a
 * specific GEA_AGENT_SLUG or GEA_AGENT_ID is configured.
 */

export interface ResolvableAgent {
  id: string;
  slug?: string;
  key?: string;
  name?: string;
  title?: string;
  description?: string | null;
  environment?: string;
}

export interface AgentResolutionTarget {
  agentSlug?: string | null;
  defaultAgentId?: string | null;
}

export type AgentResolutionResult<T extends ResolvableAgent> =
  | {
      ok: true;
      agent: T;
      matchedBy: "id" | "slug" | "key" | "name" | "title";
    }
  | {
      ok: false;
      code: "AGENT_NOT_FOUND";
      expectedSlug: string | null;
      expectedId: string | null;
      availableAgents: Array<{
        id: string;
        name: string;
        slug?: string;
        environment?: string;
      }>;
      message: string;
    };

function normalizeToken(value: string | undefined | null): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/gu, "");
}

export function resolveStrictAppAgent<T extends ResolvableAgent>(
  agents: T[],
  target: AgentResolutionTarget,
): AgentResolutionResult<T> {
  const expectedId = target.defaultAgentId?.trim() || null;
  const expectedSlug = target.agentSlug?.trim() || null;

  if (expectedId) {
    const exactId = agents.find(
      (a) => a.id.trim().toLowerCase() === expectedId.toLowerCase(),
    );
    if (exactId) {
      return { ok: true, agent: exactId, matchedBy: "id" };
    }
  }

  if (expectedSlug) {
    const exactLower = expectedSlug.toLowerCase();
    const normTarget = normalizeToken(expectedSlug);

    for (const field of ["slug", "key", "name", "title", "id"] as const) {
      const hit = agents.find((a) => {
        const raw = a[field];
        if (!raw) return false;
        const lower = raw.trim().toLowerCase();
        return lower === exactLower || normalizeToken(raw) === normTarget;
      });
      if (hit) {
        return { ok: true, agent: hit, matchedBy: field };
      }
    }
  }

  // Only allow first-agent selection if NEITHER defaultAgentId nor agentSlug was configured
  if (!expectedId && !expectedSlug && agents.length > 0) {
    return { ok: true, agent: agents[0]!, matchedBy: "id" };
  }

  const availableAgents = agents.map((a) => ({
    id: a.id,
    name: a.name ?? a.title ?? a.slug ?? a.id,
    slug: a.slug ?? a.key,
    environment: a.environment,
  }));

  const targetDesc = expectedId
    ? `GEA_AGENT_ID="${expectedId}"`
    : `GEA_AGENT_SLUG="${expectedSlug}"`;
  const availNames =
    availableAgents.length > 0
      ? availableAgents.map((a) => (a.slug ? `${a.name} (${a.slug})` : a.name)).join(", ")
      : "(none)";

  return {
    ok: false,
    code: "AGENT_NOT_FOUND",
    expectedSlug,
    expectedId,
    availableAgents,
    message: `Configured agent ${targetDesc} was not found. Refusing to fall back to another agent. Available agents: ${availNames}.`,
  };
}
