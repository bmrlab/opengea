/**
 * Lightweight per-chat stage reference tracker for cross-step grounding checks
 * (Step 2 evidenceIds -> Step 3 extract_insights -> Step 4 generate_concepts).
 * Keeps strict anti-hallucination guardrails without requiring a custom
 * Durable Object binding unsupported by `gea agent dev`'s native daemon host.
 */

interface ChatStageRefs {
  evidenceIds: Set<string>;
  insightIds: Set<string>;
}

const MAX_CHATS = 200;
const chatRefs = new Map<string, ChatStageRefs>();

function getOrCreate(chatId: string): ChatStageRefs {
  let entry = chatRefs.get(chatId);
  if (!entry) {
    if (chatRefs.size >= MAX_CHATS) {
      const oldest = chatRefs.keys().next().value;
      if (oldest) chatRefs.delete(oldest);
    }
    entry = { evidenceIds: new Set(), insightIds: new Set() };
    chatRefs.set(chatId, entry);
  }
  return entry;
}

export function resetChatStageRefs(chatId: string): void {
  chatRefs.set(chatId, { evidenceIds: new Set(), insightIds: new Set() });
}

export function recordEvidenceIds(chatId: string, evidenceIds: string[]): void {
  const entry = getOrCreate(chatId);
  entry.evidenceIds = new Set(evidenceIds);
}

export function validateEvidenceIds(
  chatId: string,
  referencedIds: string[],
): { ok: true } | { ok: false; invalidIds: string[]; availableEvidenceIds: string[] } {
  const entry = chatRefs.get(chatId);
  if (!entry || entry.evidenceIds.size === 0) return { ok: true };
  const invalidIds = referencedIds.filter((id) => !entry.evidenceIds.has(id));
  if (invalidIds.length > 0) {
    return {
      ok: false,
      invalidIds: [...new Set(invalidIds)],
      availableEvidenceIds: [...entry.evidenceIds],
    };
  }
  return { ok: true };
}

export function recordInsightIds(chatId: string, insightIds: string[]): void {
  const entry = getOrCreate(chatId);
  entry.insightIds = new Set(insightIds);
}

export function validateInsightIds(
  chatId: string,
  referencedIds: string[],
): { ok: true } | { ok: false; invalidIds: string[]; availableInsightIds: string[] } {
  const entry = chatRefs.get(chatId);
  if (!entry || entry.insightIds.size === 0) return { ok: true };
  const invalidIds = referencedIds.filter((id) => !entry.insightIds.has(id));
  if (invalidIds.length > 0) {
    return {
      ok: false,
      invalidIds: [...new Set(invalidIds)],
      availableInsightIds: [...entry.insightIds],
    };
  }
  return { ok: true };
}
