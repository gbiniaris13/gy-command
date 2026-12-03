// src/lib/helm/morning/read.ts
// One narrow look at a conversation, only when something new was said. The
// model may only point at words that are really there: every quote is checked
// against the message it claims to come from, on the right side.

import { aiChat } from "@/lib/ai";
import { parseLooseJson } from "@/lib/helm/json";
import type { TimelineItem } from "../followup/context";
import { localDate, addDays } from "../followup/calendar";
import { EMPTY_READ, ATHENS, type Read } from "./rules";

const norm = (s: string) => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** The message that really holds this quote, on the side it should be on. */
export function findQuote(items: TimelineItem[], quote: unknown, side: "in" | "out"): TimelineItem | null {
  const q = norm(String(quote ?? "")).replace(/^["']|["'.…]+$/g, "");
  if (q.length < 8) return null;
  return [...items].reverse().find((i) => i.direction === side && norm(i.text).includes(q)) ?? null;
}

const SYS = (today: string) => `You read the latest messages between a yacht charter broker (George) and one client. Today is ${today}. Answer in JSON only. Every "quote" must be copied word for word from a message (8 to 25 words); if you cannot copy it, answer null.
{
 "client_last_needs_reply": true|false|null,   // only if the LAST message is from the CLIENT: does it need an answer from George? A question, a request, a new fact, an objection = true. "Thanks", "will discuss and revert" = false. If the last message is from George: null.
 "client_asks_el": "",       // Greek, max 14 words: what the client's last message says or asks, concretely. No prices, no phone, no email.
 "wants_call": {"quote": "..."}|null,  // CLIENT asked for a call, agreed to one, or mentions one to come ("let's speak later", "call me", "before we schedule a call", "firm up"), even if George already answered the rest, and no call has happened since in the messages or notes
 "will_revert": {"quote": "..."}|null, // CLIENT wrote "I will revert", "we'll let you know", "will get back to you" and has written nothing since. NOT a polite no ("if anything changes I will let you know", "we decided otherwise")
 "had_call": true|false,     // the messages or notes show that a phone or video call between them DID take place
 "no_calls": true|false,     // the client said they do not want calls
 "declined": true|false,     // the client said no for now, chose something else, or that it is over budget and they will write only if something changes
 "promises": [{"quote":"...","what_el":"","due":"YYYY-MM-DD"|null}], // GEORGE promised to do something for the client (send, check with the owner, call, revert by a time) and the messages after it do NOT show it done. Only concrete promises of an action. "I remain at your disposal", "whenever you are ready I can hold it", offers that wait for the client = NOT promises. If a later message from George makes it depend on an answer from the client ("once you tell me the budget, I will ask the owners"), it is NOT a promise any more. what_el: Greek, max 10 words. due: the day promised; null if none said.
 "talking_points_el": ["",""] // Greek, 2 or 3 short points for a call today, only from facts in these messages, as short noun phrases addressed to George ("η νέα ημερομηνία για το γάμο"), never orders in plural. No invented facts. No prices.
}`;

export async function readConversation(items: TimelineItem[], today: string): Promise<Read | null> {
  const lines = items.filter((i) => i.text.trim()).slice(-16)
    .map((i) => `[${i.ts.slice(0, 16)} ${i.channel} ${i.direction === "in" ? "CLIENT" : i.direction === "out" ? "GEORGE" : "NOTE BY GEORGE"}] ${i.text.slice(0, 1100)}`).join("\n\n");
  if (!lines) return EMPTY_READ;
  try {
    const raw = await aiChat(SYS(today), lines, { maxTokens: 6000, temperature: 0, model: process.env.FOLLOWUP_AI_MODEL || undefined });
    const o = parseLooseJson(raw) as Record<string, unknown> | null;
    if (!o || typeof o !== "object") return null;
    return checkRead(o, items, today);
  } catch { return null; }
}

/** Only what survives the check against the real words. */
export function checkRead(o: Record<string, unknown>, items: TimelineItem[], today: string): Read {
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s*[—–]\s*/g, ", ").trim().replace(/[.;·]+$/, "").slice(0, n) : "");
  // No contact details, no prices, no word of mixed alphabets.
  const clean = (s: string) => !/[α-ωά-ώ][a-z]|[a-z][α-ωά-ώ]|[Α-Ω][a-z]/.test(s) && !/[€$£]|\beur\b|\busd\b|@|\d\s?k\b|\+?\d[\d\s().-]{7,}\d/i.test(s);
  const quoted = (v: unknown, side: "in" | "out") => findQuote(items, (v as { quote?: string } | null)?.quote, side);
  const wc = quoted(o.wants_call, "in");
  const wr = quoted(o.will_revert, "in");
  const promises: Read["promises"] = [];
  for (const p of Array.isArray(o.promises) ? (o.promises as Record<string, unknown>[]) : []) {
    const src = findQuote(items, p?.quote, "out");
    if (!src) continue;
    const said = localDate(Date.parse(src.ts), ATHENS);
    if (said < addDays(today, -21)) continue;
    const due = typeof p.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(p.due) ? p.due : /hour|today|tonight|this (afternoon|evening|morning)|shortly/i.test(src.text) ? said : addDays(said, 1);
    const what = str(p.what_el, 110);
    if (what && clean(what)) promises.push({ quote: String(p.quote).slice(0, 80), what_el: what, due: due < said ? said : due });
  }
  const asks = str(o.client_asks_el, 140);
  return {
    needsReply: typeof o.client_last_needs_reply === "boolean" ? o.client_last_needs_reply : null,
    asksEl: asks && clean(asks) ? asks + "." : "",
    wantsCall: wc ? { at: wc.ts } : null,
    willRevert: wr ? { at: wr.ts } : null,
    hadCall: o.had_call === true,
    noCalls: o.no_calls === true,
    declined: o.declined === true,
    promises: promises.slice(0, 3),
    talkingEl: (Array.isArray(o.talking_points_el) ? o.talking_points_el : []).map((x) => str(x, 120)).filter((x) => x && clean(x)).slice(0, 3),
  };
}
