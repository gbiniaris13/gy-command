// 2026-12-03 (George): "Yacht in mind", the yacht or model the client already
// has in view, in their own words. Comes from the optional question on the
// site forms, or George types it on the card when they mention it by email or
// WhatsApp. Lives at extraction.yacht_in_mind (no migration). Internal only:
// it is not part of the brief, so no draft and no proposal is written from it.

export const YACHT_IN_MIND_MAX = 120;

export function cleanYachtInMind(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, YACHT_IN_MIND_MAX) : "";
}

export function readYachtInMind(extraction: unknown): string {
  return extraction && typeof extraction === "object" ? cleanYachtInMind((extraction as { yacht_in_mind?: unknown }).yacht_in_mind) : "";
}
