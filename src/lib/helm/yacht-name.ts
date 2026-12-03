/** Type prefixes a supplier or the site may put before the name. "S/CAT" and
 *  friends are listed explicitly: the extractor's own regex stops at "S/C"
 *  and then fails the word boundary, so "S/CAT EFFIE STAR" kept its prefix. */
const TYPE_PREFIX = /^(m\/?cat|s\/?cat|p\/?cat|m\/?y|s\/?y|m\/?s|m\/?c|s\/?c|p\/?c|motor\s+yacht|sailing\s+yacht|motor\s+catamaran|sailing\s+catamaran|power\s+catamaran|catamaran|cruise\s+ship)\b[\s.:-]*/i;

/** The display name without the type prefix ("S/CAT ALMA" → "ALMA"). */
export function plainYachtName(name: string): string {
  return String(name || "").trim().replace(TYPE_PREFIX, "").trim();
}
