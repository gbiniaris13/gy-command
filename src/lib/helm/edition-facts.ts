// What an edition page may say about ONE yacht (George, 3 December 2026).
// Pure functions, no network, so every rule can be unit-tested:
//   - the day her offer reached us ("Availability confirmed with the owner on
//     ..."): read from the supplier text, or the day her card was extracted.
//     Never the request's own date; no reliable date = no sentence.
//   - whether her dates really differ from the ones the client asked for.
//   - cabins and highlights in the one shape every page expects.

import { plainYachtName } from "./yacht-name";

// ------------------------------------------------------------------ dates

const MONTH: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "2027-09-04", "4 September 2027", "Sat 4 Sept 2027, 12:00", "September 4,
 *  2027", "04/09/2027" -> "2027-09-04". A date without its year, or anything
 *  else, is null: new Date() once read "4 September 2027" as the year 2001. */
export function dayOf(input?: string | null): string | null {
  const s = String(input ?? "").trim();
  if (!s) return null;
  const out = (y: number, m: number, d: number): string | null => {
    const t = new Date(Date.UTC(y, m - 1, d));
    if (y < 2000 || y > 2100 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return t.toISOString().slice(0, 10);
  };
  let m = s.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  if (m) return out(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
  if (m && MONTH[m[2].slice(0, 3).toLowerCase()]) return out(Number(m[3]), MONTH[m[2].slice(0, 3).toLowerCase()], Number(m[1]));
  m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (m && MONTH[m[1].slice(0, 3).toLowerCase()]) return out(Number(m[3]), MONTH[m[1].slice(0, 3).toLowerCase()], Number(m[2]));
  m = s.match(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/);
  if (m) return out(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

export const DATE_NOTE = "The closest window this yacht offers to your requested dates.";

/** True only when both sides are readable AND they differ. */
export function datesDiffer(
  card: { from?: string | null; to?: string | null },
  request: { from?: string | null; to?: string | null },
): boolean {
  const cf = dayOf(card.from), ct = dayOf(card.to), rf = dayOf(request.from), rt = dayOf(request.to);
  return (!!cf && !!rf && cf !== rf) || (!!ct && !!rt && ct !== rt);
}

/** The card's dates as the edition printed them ("Athens → Athens · 4
 *  September 2027 - 11 September 2027"). */
export function voyageDates(voyageLine?: string | null): { from: string | null; to: string | null } {
  const s = String(voyageLine ?? "");
  const tail = s.slice(s.lastIndexOf("·") + 1);
  const parts = tail.split(/\s+(?:-|–|—|to)\s+/);
  return { from: dayOf(parts[0]), to: dayOf(parts[1]) };
}

// ------------------------------------------------- the day the offer arrived

const EMAIL_HEAD = /^─+ EMAIL \[gmail:/;
const EDITION_HEAD = /^-{3,} EDITION No\. \d+ \(([^)]*)\)/;
const ADDED_HEAD = /^-{3,} ADDITIONAL SUPPLIER/;
const QUOTED_FROM_HERE = /^\s*>?\s*On .{4,200}wrote:\s*$|^-{2,}\s*on .*wrote\s*-{2,}|^-{3,}\s*(?:Original|Forwarded) message/i;
const PRICE = /(?:€|\beur(?:o|os)?\b)\s*\d|\d\s*(?:€|eur(?:o|os)?\b)|\d\s*\/\s*w(?:ee)?k/i;
const REFUSED = /no longer available|not available|unavailable|already booked|is booked|withdrawn/i;
const REACH = 45; // lines below her name in which her price must stand

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");

/** The supplier names she is written with: as stored, without the type prefix,
 *  and in capitals. Case matters: a yacht called Line is not the word "line". */
function spellings(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const p = plainYachtName(n);
    if (p.length < 2) continue;
    out.add(p);
    out.add(p.toUpperCase());
  }
  return [...out];
}

/** The latest dated offer for this yacht in the supplier text ("2026-12-03"),
 *  else null. An offer = her name with a price under it, in the supplier's own
 *  words (never in the quoted history). `others` are the request's other
 *  yachts: "FREEDOM" must not answer for "FREEDOM ONE WAY". */
export function offerDateFor(names: string[], others: string[], supplierRaw?: string | null): string | null {
  const own = spellings(names);
  if (!own.length) return null;
  const ownRe = new RegExp(`(?<![A-Za-z0-9])(?:${own.map(esc).join("|")})(?![A-Za-z0-9])`);
  const longer = spellings(others).filter((o) => !own.includes(o) && own.some((n) => o.includes(n)));
  const longerRe = longer.length ? new RegExp(`(?<![A-Za-z0-9])(?:${longer.map(esc).join("|")})(?![A-Za-z0-9])`, "g") : null;

  const lines = String(supplierRaw ?? "").replace(/ /g, " ").split(/\r?\n/);
  let date: string | null = null, kind: "email" | "paste" = "paste", quoted = false, headerLeft = 0;
  let best: string | null = null, refusedOn: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (EMAIL_HEAD.test(l)) { date = null; kind = "email"; quoted = false; headerLeft = 5; continue; }
    const ed = l.match(EDITION_HEAD);
    if (ed) { date = dayOf(ed[1]); kind = "paste"; quoted = false; headerLeft = 0; continue; }
    if (ADDED_HEAD.test(l)) { date = null; kind = "paste"; quoted = false; headerLeft = 0; continue; }
    if (kind === "email" && headerLeft > 0) {
      headerLeft--;
      const d = l.match(/^Date:\s*(.+)$/i);
      if (d) { date = dayOf(d[1]); headerLeft = 0; }
      continue;
    }
    if (QUOTED_FROM_HERE.test(l)) quoted = kind === "email" ? true : quoted;
    if (quoted) continue;
    // Pasted text dates itself: "Offers received 3 Dec 2026", "From: Vassia, 12 Nov 2026".
    if (kind === "paste") {
      const own = l.match(/^\s*(?:offers?\s+received|received|from|date|sent)\b[:\s](.*)$/i);
      const d = own && l.length < 160 ? dayOf(own[1]) : null;
      if (d) date = d;
    }
    const bare = longerRe ? l.replace(longerRe, " ") : l;
    if (!date || !ownRe.test(bare)) continue;
    if (REFUSED.test(l)) { if (!refusedOn || date > refusedOn) refusedOn = date; continue; }
    let priced = false;
    for (let k = i; k < Math.min(lines.length, i + REACH) && !priced; k++) {
      if (k > i && (EMAIL_HEAD.test(lines[k]) || EDITION_HEAD.test(lines[k]) || ADDED_HEAD.test(lines[k]) || QUOTED_FROM_HERE.test(lines[k]))) break;
      priced = PRICE.test(lines[k]);
    }
    if (priced && (!best || date > best)) best = date;
  }
  return best && refusedOn && refusedOn >= best ? null : best;
}

type CardLike = { vessel_name?: { value?: unknown }; extracted_at?: unknown };
type ExtractionLike = {
  yachts?: CardLike[];
  reconciliation?: { at?: unknown; detected_names?: unknown } | null;
} | null | undefined;

/** The day to print for one yacht of an edition: her latest dated offer, else
 *  the day her card was extracted, else null (the sentence is dropped). The
 *  request's own date is never a source. `cardNames` are the names George typed
 *  on the cards, in card order ("FREEDOM · ATHENS TO LEFKAS" on "FREEDOM ONE WAY"). */
export function confirmationDayFor(
  yachtName: string,
  extraction: ExtractionLike,
  cardNames: (string | undefined)[],
  supplierRaw?: string | null,
): string | null {
  const key = (s: unknown) => plainYachtName(String(s ?? "")).toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = key(yachtName);
  if (!want) return null;
  const cards = Array.isArray(extraction?.yachts) ? extraction!.yachts! : [];
  const exName = (c?: CardLike) => (typeof c?.vessel_name?.value === "string" ? c.vessel_name.value : "");
  const hits = cards.map((_, i) => i).filter((i) => key(cardNames[i] || exName(cards[i])) === want);
  const idx = hits.length ? hits : cards.map((_, i) => i).filter((i) => key(exName(cards[i])) === want);
  const card = idx.length === 1 ? cards[idx[0]] : undefined;
  const names = card && exName(card) ? [exName(card)] : [yachtName];
  const others = [...cards.map(exName), ...cardNames.map((n) => n || "")].filter((n) => n && key(n) !== key(names[0]));
  const offered = offerDateFor(names, others, supplierRaw);
  if (offered) return offered;
  const stamped = dayOf(typeof card?.extracted_at === "string" ? card.extracted_at : null);
  if (stamped) return stamped;
  // Cards from before the stamp: the last extraction names the yachts it read.
  const rec = extraction?.reconciliation;
  const recNames = Array.isArray(rec?.detected_names) ? (rec!.detected_names as unknown[]).map(key) : [];
  return recNames.includes(key(names[0])) ? dayOf(typeof rec?.at === "string" ? rec.at : null) : null;
}

// ------------------------------------------------------ cabins, highlights

/** Cabins always as [cabin, detail]. The model also returns plain strings
 *  ("Master suite") and objects; read as pairs those came out as "M (a)". */
export function cabinPairs(x: unknown): [string, string][] {
  if (!Array.isArray(x)) return [];
  return x
    .map((c): [string, string] => {
      if (Array.isArray(c)) return [String(c[0] ?? "").trim(), String(c[1] ?? "").trim()];
      if (c && typeof c === "object") {
        const v = Object.values(c);
        return [String(v[0] ?? "").trim(), String(v[1] ?? "").trim()];
      }
      return [String(c ?? "").trim(), ""];
    })
    .filter(([a, b]) => a || b);
}

export function cabinText(x: unknown): string {
  return cabinPairs(x).map(([a, b]) => (a && b ? `${a} (${b})` : a || b)).join("; ");
}

/** "Based in Athens" is where she lives, not why she is chosen. */
export function onlyHomePort(highlights: unknown): boolean {
  const h = Array.isArray(highlights) ? highlights.map((s) => String(s ?? "").trim()).filter(Boolean) : [];
  return h.length > 0 && h.every((s) => s.length < 60 && /^(?:based\s+(?:in|at|out of)|home\s*port)\b/i.test(s));
}
