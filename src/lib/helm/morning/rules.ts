// src/lib/helm/morning/rules.ts
// GEORGE'S MORNING HELM (3/12/2026): the rules, in plain code.
//
// Everything here is pure: facts in, action items out. No database, no Gmail,
// no model. collect.ts gathers the facts, render.ts writes the email.
// A client appears once: the highest section wins. Suppliers and deadlines
// are separate matters and keep their own line.

import { addDays, daysBetween, weekday, localDate, zonedToUtc, fmtInZone } from "../followup/calendar";

export const ATHENS = "Europe/Athens";
const HOUR = 3600000;
const DAY = 24 * HOUR;

export type Section = "reply" | "call" | "followup" | "supplier" | "deadline" | "dust";
export const SECTION_TITLE: Record<Section, string> = {
  reply: "1. ΑΠΑΝΤΑ ΤΩΡΑ",
  call: "2. ΠΑΡΕ ΤΗΛΕΦΩΝΟ ΣΗΜΕΡΑ",
  followup: "3. FOLLOW-UPS ΣΗΜΕΡΑ",
  supplier: "4. SUPPLIERS",
  deadline: "5. ΠΡΟΘΕΣΜΙΕΣ",
  dust: "6. ΚΑΡΤΕΛΕΣ ΠΟΥ ΣΚΟΝΙΖΟΝΤΑΙ",
};
export const SECTIONS: Section[] = ["reply", "call", "followup", "supplier", "deadline", "dust"];

export type Item = {
  section: Section;
  requestId: string;
  client: string;
  ref: string;
  why: string;
  action: string;
  /** "ώρα πελάτη 06:12 (New York)" */
  clientTime?: string;
  talking?: string[];
  /** one extra line under the item (yacht in mind, comparing) */
  note?: string;
  draft?: boolean;
  late?: boolean;
  /** hours the client has waited; sorts section 1 */
  waitingHours?: number;
  /** order inside section 2: asked for a call first */
  weight?: number;
  /** identity for "Έγινε": the item comes back only if `sig` changes */
  key: string;
  sig: string;
  snoozeDays?: number;
};

// ── What we know about one request ─────────────────────────────────────────
export type Promise_ = { quote: string; what_el: string; due: string };
export type Read = {
  needsReply: boolean | null;
  asksEl: string;
  wantsCall: { at: string } | null;
  willRevert: { at: string } | null;
  hadCall: boolean;
  noCalls: boolean;
  declined: boolean;
  promises: Promise_[];
  talkingEl: string[];
};
export const EMPTY_READ: Read = { needsReply: null, asksEl: "", wantsCall: null, willRevert: null, hadCall: false, noCalls: false, declined: false, promises: [], talkingEl: [] };

export type Facts = {
  id: string;
  status: string;
  ref: string;
  client: string;
  isAgent: boolean;
  email: string | null;
  phone: string | null;
  tz: string;
  tzGuess: boolean;
  createdAt: string;
  budget: string | null;
  guests: string | null;
  datesFrom: string | null;
  /** Gmail could not be read: nothing about the conversation is claimed. */
  blind: boolean;
  lastIn: string | null;
  lastInChannel: string | null;
  lastOut: string | null; // personal, never the automatic acknowledgement
  everOut: boolean;
  read: Read;
  lastCall: string | null; // a call on record (card log, plan tick, note)
  /** follow-up plan */
  followUpAt: string | null;
  step: { touch?: string; kind?: string; how?: string | null } | null;
  sentAt: string | null;
  hasPlan: boolean;
  clientDate: string | null; // the day the client asked for
  /** the Edition */
  views: number;
  viewsLast72h: number | null; // null = not measured yet
  lastView: string | null;
  hold: { yacht: string; at: string } | null;
  optionExpires: string | null;
  earlyBooking: string | null;
  lastActivity: string | null;
  planNext: string | null;
  contractDocs: string[];
  /** the yacht the client named, and whether a proposal has left yet */
  yachtInMind: string | null;
  proposalSent: boolean;
  suppliers: SupplierFact[];
  draftReady: boolean;
  /** newest word or record on this card; a draft is valid only for it */
  newest: string;
};
export type SupplierFact = { email: string; at: string; replied: boolean; pending: { id: string; at: string }[] };

// ── Small helpers ──────────────────────────────────────────────────────────
export const el = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const ms = (iso: string) => Date.parse(iso);
export function waitedEl(hours: number): string {
  if (hours < 1) return "λιγότερο από 1 ώρα";
  if (hours < 48) return el(Math.round(hours), "ώρα", "ώρες");
  return el(Math.floor(hours / 24), "μέρα", "μέρες");
}
export function athensDay(nowMs: number): string { return localDate(nowMs, ATHENS); }
export function dmy(day: string): string { return `${Number(day.slice(8, 10))}/${Number(day.slice(5, 7))}${""}`; }

const CITY: Record<string, string> = {
  "America/New_York": "Νέα Υόρκη", "America/Chicago": "Σικάγο", "America/Denver": "Ντένβερ", "America/Phoenix": "Φοίνιξ",
  "America/Los_Angeles": "Λος Άντζελες", "Europe/London": "Λονδίνο", "Europe/Athens": "Αθήνα", "Asia/Dubai": "Ντουμπάι",
  "Australia/Sydney": "Σίδνεϊ", "Europe/Paris": "Παρίσι", "Asia/Jerusalem": "Ιερουσαλήμ", "America/Sao_Paulo": "Σάο Πάολο",
  "Asia/Singapore": "Σιγκαπούρη", "Asia/Riyadh": "Ριάντ",
};
export function clientTimeEl(f: Pick<Facts, "tz" | "tzGuess">, nowMs: number): string {
  const t = fmtInZone(nowMs, f.tz).slice(11);
  const place = CITY[f.tz] ?? f.tz.split("/").pop()!.replace(/_/g, " ");
  return `ώρα πελάτη ${t}, ${place}${f.tzGuess ? " (υπόθεση)" : ""}`;
}

/** The best Athens window to call today: inside 09:00-22:00 Athens AND the
 *  client's own 09:00-20:00, from now on; mid-morning or late afternoon of the
 *  client when it fits. Null = no overlap left today. */
export function callWindow(tz: string, nowMs: number): { athens: string; client: string } | null {
  const today = athensDay(nowMs);
  const aFrom = Math.max(zonedToUtc(today, "09:00", ATHENS), nowMs);
  const aTo = zonedToUtc(today, "22:00", ATHENS);
  let best: [number, number] | null = null;
  for (const d of [addDays(localDate(nowMs, tz), -1), localDate(nowMs, tz), addDays(localDate(nowMs, tz), 1)]) {
    const from = Math.max(aFrom, zonedToUtc(d, "09:00", tz));
    const to = Math.min(aTo, zonedToUtc(d, "20:00", tz));
    if (to - from >= HOUR / 2 && (!best || to - from > best[1] - best[0])) best = [from, to];
  }
  if (!best) return null;
  const [from, to] = best;
  for (const d of [localDate(from, tz), localDate(to, tz)]) {
    for (const [a, b] of [["10:00", "12:00"], ["16:00", "18:00"]] as const) {
      const f = Math.max(from, zonedToUtc(d, a, tz));
      const t = Math.min(to, zonedToUtc(d, b, tz));
      if (t - f >= HOUR / 2) return span(f, t, tz);
    }
  }
  return span(from, Math.min(to, from + 2 * HOUR), tz);
}
function span(f: number, t: number, tz: string) {
  const h = (x: number, z: string) => fmtInZone(x, z).slice(11);
  return { athens: `${h(f, ATHENS)}-${h(t, ATHENS)}`, client: `${h(f, tz)}-${h(t, tz)}` };
}

/** Business hours (Mon-Fri 09:00-18:00 Athens) between two instants. */
export function businessHours(fromMs: number, toMs: number): number {
  let h = 0;
  for (let d = athensDay(fromMs); d <= athensDay(toMs); d = addDays(d, 1)) {
    if ([0, 6].includes(weekday(d))) continue;
    const a = Math.max(fromMs, zonedToUtc(d, "09:00", ATHENS));
    const b = Math.min(toMs, zonedToUtc(d, "18:00", ATHENS));
    if (b > a) h += (b - a) / HOUR;
  }
  return h;
}

/** "TBC", "Not stated" and the like are not a budget. */
export function missingBasics(f: Pick<Facts, "budget" | "guests" | "datesFrom">): string[] {
  const empty = (v: string | null) => !v || !v.trim() || /^(tbc|tbd|not stated|no budget|no figure|unknown|\?|-)/i.test(v.trim());
  const out: string[] = [];
  if (empty(f.budget)) out.push("budget");
  if (!f.datesFrom) out.push("ημερομηνίες");
  if (empty(f.guests)) out.push("άτομα");
  return out;
}

/** Mails that leave by themselves or in a wave: never an answer to a client. */
const AUTO_OUT = /(charter inquiry has reached me|enquiry is with george|inquiry is with george|happy thanksgiving|thanksgiving|season.?s greetings|merry christmas|happy new year|happy birthday|newsletter|the edition of the week|from the bridge)/i;
export function isAutoOutbound(subject: string | undefined): boolean {
  return AUTO_OUT.test((subject ?? "").replace(/^(re|fwd?):\s*/i, "")) && !/^re:/i.test((subject ?? "").trim());
}

const CALL_NOTE = /(\[Call\]|logged by hand · phone call|done \(call\)|\bvideo call\b|\bzoom call\b|μιλήσαμε (στο )?τηλ|πήρα τηλ|τηλεφωνικ)/i;
export function isCallNote(body: string): boolean { return CALL_NOTE.test(body); }

const OPEN = ["new", "drafted", "sent", "in_conversation", "negotiating"];
/** A conversation about a proposal. A card still named "drafted" counts once
 *  its proposal has left (a second version reopens it as a draft). */
const talking = (f: Facts) => ["sent", "in_conversation", "negotiating"].includes(f.status) || (f.status === "drafted" && !!f.sentAt);

const TOUCH_EL: Record<string, string> = {
  availability_update: "νέο διαθεσιμότητας", itinerary_idea: "ιδέα διαδρομής", crew_bio: "το πλήρωμα", photo_video: "φωτό ή βίντεο",
  voice_note: "φωνητικό", testimonial: "λόγια πελάτη", all_in_cost_clarity: "καθαρό συνολικό κόστος", meltemi_weather_guide: "καιρός και μελτέμι",
  greek_event: "ελληνικό γεγονός", insider_tip: "μυστικό του τόπου", early_booking_deadline: "προθεσμία early booking", new_yacht: "νέο σκάφος",
  discovery_question: "μία ερώτηση", one_click_question: "ερώτηση ενός κλικ", no_oriented_question: "ερώτηση «όχι»", forwardable_one_pager: "σελίδα να την προωθήσει",
  alternative_dates_or_yacht: "άλλες ημερομηνίες ή σκάφος", holiday_greeting_no_ask: "ευχή χωρίς ερώτηση", journal_or_charter_index: "άρθρο ή Charter Index",
  permission_to_close: "τίμιο κλείσιμο",
};
export function touchEl(step: Facts["step"]): { type: string; channel: string } {
  const t = step?.touch ?? "";
  const type = TOUCH_EL[t] ?? (step?.kind === "bye" ? "τίμιο κλείσιμο" : "follow-up");
  return { type, channel: t === "voice_note" ? "φωνητικό στο WhatsApp" : "email + WhatsApp" };
}

// ── Sections 1, 2, 3, 6 for one client ─────────────────────────────────────
function replyItem(f: Facts, now: number): Item | null {
  const base = { section: "reply" as const, requestId: f.id, client: f.client, ref: f.ref, clientTime: clientTimeEl(f, now), draft: f.draftReady };
  // The client's last message has no answer.
  if (!f.blind && f.lastIn && (!f.lastOut || f.lastIn > f.lastOut) && f.read.needsReply !== false) {
    const h = (now - ms(f.lastIn)) / HOUR;
    const also = f.read.wantsCall ? " ή πάρε τηλέφωνο, το ζήτησε" : "";
    return {
      ...base, waitingHours: h, late: h > 24,
      why: `Έγραψε ${f.lastInChannel === "whatsapp" ? "στο WhatsApp" : f.lastInChannel === "imessage" ? "με SMS" : "με email"} πριν από ${waitedEl(h)}${f.read.asksEl ? `: ${f.read.asksEl}` : "."}`,
      action: `Γιώργο, απάντησε σήμερα${also}.`, key: `reply:${f.id}`, sig: f.lastIn,
    };
  }
  // Nobody has answered this new request at all.
  if (!f.blind && OPEN.includes(f.status) && !f.everOut && (f.status === "new" || f.email || f.phone)) {
    const h = (now - ms(f.createdAt)) / HOUR;
    return { ...base, waitingHours: h, late: h > 24, why: `Νέο αίτημα χωρίς πρώτη απάντηση εδώ και ${waitedEl(h)}.`, action: "Γιώργο, στείλε σήμερα την πρώτη σου απάντηση.", key: `first:${f.id}`, sig: f.createdAt };
  }
  // A hold the client pressed in the Edition.
  if (f.hold && talking(f) && (!f.lastOut || f.hold.at > f.lastOut)) {
    const h = (now - ms(f.hold.at)) / HOUR;
    return { ...base, waitingHours: h, late: h > 24, why: `Ζήτησε 48ωρο hold για ${f.hold.yacht} πριν από ${waitedEl(h)}.`, action: "Γιώργο, ρώτα τον owner και απάντησε σήμερα.", key: `hold:${f.id}`, sig: f.hold.at };
  }
  // A promise of ours, due today or overdue.
  const today = athensDay(now);
  const p = f.blind ? null : [...f.read.promises].sort((a, b) => a.due.localeCompare(b.due)).find((x) => x.due <= today);
  if (p && OPEN.includes(f.status)) {
    const late = daysBetween(p.due, today);
    const h = late > 0 ? late * 24 : 0;
    return { ...base, waitingHours: h, late: late >= 1, why: `Υποσχέθηκες: ${p.what_el}${late >= 1 ? ` (για ${dmy(p.due)}, ${el(late, "μέρα", "μέρες")} πίσω)` : " (για σήμερα)"}.`, action: "Γιώργο, κράτα την υπόσχεση σήμερα.", key: `promise:${f.id}`, sig: p.due + p.quote.slice(0, 24) };
  }
  return null;
}

/** Yacht in mind, only until the first proposal leaves. */
export function yachtNote(f: Pick<Facts, "yachtInMind" | "proposalSent">): string | null {
  return f.yachtInMind && !f.proposalSent ? `Ο πελάτης έχει στο μυαλό του: ${f.yachtInMind}. Τσέκαρέ το με τον owner.` : null;
}
const COMPARE = "Ρώτα αν συγκρίνει με άλλο σκάφος.";
/** Two days with our word last and nothing back. */
function silentSince(f: Facts, now: number): boolean {
  return !!f.lastOut && (!f.lastIn || f.lastIn < f.lastOut) && now - ms(f.lastOut) >= 2 * DAY;
}

function callItem(f: Facts, now: number): Item | null {
  if (f.blind || !talking(f) || f.read.noCalls) return null;
  const today = athensDay(now);
  const after = (t: string) => !!f.lastCall && f.lastCall > t;
  const agreedLater = f.read.declined || (!!f.clientDate && f.clientDate > today);
  let why = "", sig = "", kind = "", snooze: number | undefined;
  if (f.read.wantsCall && !after(f.read.wantsCall.at) && now - ms(f.read.wantsCall.at) < 21 * DAY) {
    kind = "asked"; sig = f.read.wantsCall.at; why = `Είπε ότι θέλει να μιλήσετε (${dmy(localDate(ms(sig), ATHENS))}).`;
  } else if (!agreedLater && (f.viewsLast72h ?? 0) >= 3 && (!f.lastIn || now - ms(f.lastIn) > 72 * HOUR) && !recentCall(f, now, 3)) {
    kind = "opens"; sig = "opens"; snooze = 3; why = `Άνοιξε την πρόταση ${f.viewsLast72h} φορές σε 72 ώρες και δεν απάντησε.`;
  } else if (!agreedLater && f.read.willRevert && !after(f.read.willRevert.at) && now - ms(f.read.willRevert.at) >= 2 * DAY && now - ms(f.read.willRevert.at) < 21 * DAY && f.lastIn && f.lastIn <= f.read.willRevert.at) {
    kind = "revert"; sig = f.read.willRevert.at; why = `Είπε ότι θα επανέλθει πριν από ${waitedEl((now - ms(sig)) / HOUR)} και σώπασε.`;
  } else if (!agreedLater && !f.lastCall && !f.read.hadCall && isHot(f, now)) {
    kind = "never"; sig = "never"; snooze = 14; why = `Ζεστή επαφή και δεν έχετε μιλήσει ποτέ με φωνή${f.lastView && now - ms(f.lastView) < 10 * DAY ? ` (άνοιξε την πρόταση ${f.views} φορές, τελευταία ${dmy(localDate(ms(f.lastView), ATHENS))})` : ""}.`;
  }
  if (!kind) return null;
  const w = callWindow(f.tz, now);
  const action = !f.phone
    ? "Δεν έχουμε τηλέφωνο: ζήτα αριθμό και ώρα με ένα μήνυμα."
    : w ? `Πάρε τηλέφωνο σήμερα ${w.athens} Αθήνας (${w.client} ώρα πελάτη).` : "Σήμερα δεν μένει κοινή ώρα: κλείσε ραντεβού για αύριο με ένα μήνυμα.";
  const weight = { asked: 4, opens: 3, revert: 2, never: 1 }[kind];
  // The proposal is with them and they are silent, or "will revert".
  const compare = f.proposalSent && kind !== "asked" && (kind === "revert" || kind === "opens" || silentSince(f, now));
  return { section: "call", requestId: f.id, client: f.client, ref: f.ref, why, action, weight, clientTime: clientTimeEl(f, now), talking: f.read.talkingEl.slice(0, 3), note: compare ? COMPARE : undefined, key: `call:${kind}:${f.id}`, sig, snoozeDays: snooze };
}
function recentCall(f: Facts, now: number, days: number) { return !!f.lastCall && now - ms(f.lastCall) < days * DAY; }
/** The Helm's own heat order: a live thread, or five opens and more. Only when
 *  the client has moved in the last ten days. */
export function isHot(f: Facts, now: number): boolean {
  const live = f.status === "in_conversation" || f.status === "negotiating";
  if (!live && f.views < 5) return false;
  const moved = [f.lastIn, f.lastView].filter(Boolean).sort().at(-1) as string | undefined;
  return !!moved && now - ms(moved) < 10 * DAY;
}

function followItem(f: Facts, now: number): Item | null {
  if (!talking(f)) return null;
  const today = athensDay(now);
  if (f.lastOut && athensDay(ms(f.lastOut)) === today) return null; // he already spoke to them today
  const base = { section: "followup" as const, requestId: f.id, client: f.client, ref: f.ref, clientTime: clientTimeEl(f, now), draft: f.draftReady };
  const endOfToday = zonedToUtc(addDays(today, 1), "00:00", ATHENS);
  // The agreed day, unless the plan already moved on (George wrote earlier).
  const planAhead = !!f.followUpAt && ms(f.followUpAt) >= endOfToday;
  if (f.clientDate && f.clientDate <= today && !planAhead && daysBetween(f.clientDate, today) <= 14 && (!f.lastOut || localDate(ms(f.lastOut), ATHENS) < f.clientDate)) {
    const t = touchEl(f.step);
    return { ...base, why: `Η μέρα που συμφωνήσατε (${dmy(f.clientDate)}).`, action: t.type === "φωνητικό" ? `Στείλε σήμερα ${t.channel}.` : `Γράψε σήμερα: ${t.type}, ${t.channel}.`, key: `fu:${f.id}`, sig: `agreed:${f.clientDate}` };
  }
  if (f.followUpAt && ms(f.followUpAt) < endOfToday) {
    const late = daysBetween(localDate(ms(f.followUpAt), ATHENS), today);
    const t = touchEl(f.step);
    return { ...base, why: late >= 1 ? `Στο πλάνο από ${dmy(localDate(ms(f.followUpAt), ATHENS))}, ${el(late, "μέρα", "μέρες")} πίσω.` : "Στο πλάνο για σήμερα.", action: t.type === "φωνητικό" ? `${cap(t.channel)}.` : `${cap(t.type)}, ${t.channel}.`, key: `fu:${f.id}`, sig: f.followUpAt.slice(0, 10) };
  }
  if (!f.hasPlan && f.status === "sent" && f.sentAt && (!f.lastIn || f.lastIn < f.sentAt)) {
    const age = Math.floor((now - ms(f.sentAt)) / DAY);
    const mark = age >= 10 ? 10 : age >= 5 ? 5 : age >= 2 ? 2 : 0;
    if (mark && (!f.lastOut || now - ms(f.lastOut) >= 2 * DAY)) {
      return { ...base, why: `Πρόταση χωρίς απάντηση εδώ και ${el(age, "μέρα", "μέρες")}, χωρίς πλάνο.`, action: "Follow-up, email + WhatsApp.", key: `fu:${f.id}`, sig: `sent:${mark}` };
    }
  }
  return null;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function dustItem(f: Facts, now: number): Item | null {
  if (!["new", "drafted", "sent", "in_conversation"].includes(f.status)) return null;
  const today = athensDay(now);
  const miss = missingBasics(f);
  const act = f.lastActivity ?? f.createdAt;
  const idle = Math.floor((now - ms(act)) / DAY);
  // A card whose next touch is already planned ahead is waiting, not dusty.
  const planned = !!f.planNext && f.planNext >= today;
  const dusty = idle >= 7 && !planned;
  if (!dusty && !miss.length) return null;
  const bits = [dusty ? `Καμία κίνηση εδώ και ${el(idle, "μέρα", "μέρες")}` : "", miss.length ? `λείπουν: ${miss.join(", ")}` : ""].filter(Boolean);
  return {
    section: "dust", requestId: f.id, client: f.client, ref: f.ref, why: `${cap(bits.join(", "))}.`,
    action: dusty ? "Αποφάσισε: συνέχεια, ερώτηση ή κλείσιμο." : "Ρώτα τα στην επόμενη επαφή.",
    key: `dust:${f.id}`, sig: `${dusty ? "d" : ""}${miss.join()}`, snoozeDays: 7,
  };
}

function supplierItems(f: Facts, now: number): Item[] {
  if (!OPEN.includes(f.status)) return [];
  const out: Item[] = [];
  const base = { section: "supplier" as const, requestId: f.id, client: f.client, ref: f.ref };
  // One address can hold two threads: a reply on either counts.
  const byMail = new Map<string, SupplierFact[]>();
  for (const s of f.suppliers) byMail.set(s.email, [...(byMail.get(s.email) ?? []), s]);
  const silent: string[] = [];
  let oldest = 0;
  for (const [mail, list] of byMail) {
    if (list.some((s) => s.replied)) continue;
    const first = Math.max(...list.map((s) => ms(s.at)));
    if (now - first > 10 * DAY) continue;
    const h = businessHours(first, now);
    if (h >= 4) { silent.push(mail); oldest = Math.max(oldest, h); }
  }
  if (silent.length) out.push({ ...base, why: `Δεν απάντησαν (${Math.round(oldest)} εργάσιμες ώρες): ${silent.join(", ")}.`, action: "Αποφάσισε αν θέλεις υπενθύμιση.", key: `sup:${f.id}`, sig: silent.slice().sort().join() });
  const pend = f.suppliers.filter((s) => s.pending.length);
  if (pend.length) {
    const n = pend.reduce((a, s) => a + s.pending.length, 0);
    out.push({ ...base, why: `${n === 1 ? "1 απάντηση ήρθε και δεν έχει περαστεί" : `${n} απαντήσεις ήρθαν και δεν έχουν περαστεί`}: ${pend.map((s) => s.email).join(", ")}.`, action: "Άνοιξε την καρτέλα και πέρασέ τες.", key: `imp:${f.id}`, sig: pend.flatMap((s) => s.pending.map((x) => x.id)).sort().join() });
  }
  return out;
}

function openDeadlines(f: Facts, now: number): Item[] {
  const today = athensDay(now);
  const out: Item[] = [];
  const base = { section: "deadline" as const, requestId: f.id, client: f.client, ref: f.ref };
  for (const [day, name] of [[f.optionExpires, "Το option"], [f.earlyBooking, "Η προσφορά early booking"]] as const) {
    if (!day) continue;
    const d = daysBetween(today, day);
    if (d >= 0 && d <= 3) out.push({ ...base, why: `${name} λήγει ${d === 0 ? "σήμερα" : d === 1 ? "αύριο" : `σε ${d} μέρες`} (${dmy(day)}).`, action: "Ενημέρωσε σήμερα τον πελάτη ή ζήτα παράταση.", clientTime: clientTimeEl(f, now), key: `opt:${f.id}:${day}`, sig: day });
  }
  if (f.contractDocs.length && !f.contractDocs.some(isSignedName)) out.push({ ...base, why: "Υπάρχει συμβόλαιο στην καρτέλα χωρίς υπογεγραμμένο αντίγραφο.", action: "Ζήτα την υπογραφή.", key: `sig:${f.id}`, sig: f.contractDocs.join() });
  return out;
}
export const isSignedName = (n: string) => /signed|executed/i.test(n);

// ── Won charters: only here, only dated facts ──────────────────────────────
export type WonFact = {
  id: string; client: string; ref: string; vessel: string | null; from: string | null; to: string | null;
  payment: string; notes: string; docs: { type: string; name: string }[]; whiteLabel: boolean; isAgent: boolean;
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "Second instalment EUR 16,435 due 4 May 2027" → 2027-05-04. Contract date first. */
export function balanceDue(w: Pick<WonFact, "notes" | "from">): { day: string; source: "contract" | "estimate" } | null {
  const m = w.notes.match(/second instalment[^.]*?due\s+(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/i);
  if (m) {
    const mo = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    if (mo) return { day: `${m[3]}-${String(mo).padStart(2, "0")}-${m[1].padStart(2, "0")}`, source: "contract" };
  }
  return w.from ? { day: addDays(w.from, -45), source: "estimate" } : null;
}
export function wonItems(w: WonFact, now: number): Item[] {
  const today = athensDay(now);
  const out: Item[] = [];
  const base = { section: "deadline" as const, requestId: w.id, client: w.client, ref: w.ref };
  const contracts = w.docs.filter((d) => d.type === "contract");
  if (!contracts.length) out.push({ ...base, why: "Won χωρίς συμβόλαιο στην καρτέλα.", action: "Ανέβασε το υπογεγραμμένο ή ζήτα το.", key: `nocontract:${w.id}`, sig: "none", snoozeDays: 7 });
  else if (!contracts.some((d) => isSignedName(d.name))) out.push({ ...base, why: "Το συμβόλαιο στην καρτέλα δεν φαίνεται υπογεγραμμένο.", action: "Ζήτα την υπογραφή.", key: `sig:${w.id}`, sig: contracts.map((d) => d.name).join() });
  const bal = balanceDue(w);
  if (bal && ["unpaid", "deposit_paid"].includes(w.payment)) {
    const d = daysBetween(today, bal.day);
    if (d <= 14 && d >= -60 && (!w.to || w.to >= today)) out.push({ ...base, why: `Υπόλοιπο ${d < 0 ? `έληξε ${dmy(bal.day)}` : d === 0 ? "σήμερα" : `σε ${el(d, "μέρα", "μέρες")} (${dmy(bal.day)})`}${bal.source === "estimate" ? ", υπολογισμός: επιβίβαση μείον 45" : ", από το συμβόλαιο"}.`, action: "Στείλε υπενθύμιση πληρωμής.", key: `bal:${w.id}`, sig: bal.day });
  }
  if (contracts.some((d) => isSignedName(d.name)) && !/commission/i.test(w.notes) && !w.docs.some((d) => d.type === "invoice")) {
    out.push({ ...base, why: `Υπογεγραμμένο${w.vessel ? ` (${w.vessel})` : ""}, χωρίς ίχνος τιμολογίου προμήθειας στην καρτέλα.`, action: "Έκδωσέ το ή γράψε στην καρτέλα ότι εκδόθηκε.", key: `inv:${w.id}`, sig: "inv", snoozeDays: 7 });
  }
  if (w.to && !w.whiteLabel && !w.isAgent) {
    const d = daysBetween(w.to, today);
    if (d >= 3 && d <= 7) out.push({ ...base, why: `Το ταξίδι τελείωσε πριν από ${d} μέρες.`, action: "Ζήτα κριτική: πρώτα Google, μετά Trustpilot.", key: `rev:${w.id}`, sig: w.to });
  }
  return out;
}

// ── All together ───────────────────────────────────────────────────────────
export type DoneMap = Record<string, { sig: string; at: string }>;
export function isDone(i: Pick<Item, "key" | "sig" | "snoozeDays">, done: DoneMap, now: number): boolean {
  const d = done[i.key];
  if (!d || d.sig !== i.sig) return false;
  return i.snoozeDays ? now - ms(d.at) < i.snoozeDays * DAY : true;
}

export function buildItems(facts: Facts[], won: WonFact[], done: DoneMap, now: number): Item[] {
  const out: Item[] = [];
  // One conversation per address: a returning client's newest open request
  // owns it, so one unanswered email is not listed twice.
  const owner = new Map<string, string>();
  for (const f of [...facts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const k = f.email?.toLowerCase();
    if (k && !owner.has(k)) owner.set(k, f.id);
  }
  for (const f of facts) {
    const owns = !f.email || owner.get(f.email.toLowerCase()) === f.id;
    const candidates: (Item | null)[] = owns ? [replyItem(f, now), callItem(f, now), followItem(f, now), dustItem(f, now)] : [followItem(f, now), dustItem(f, now)];
    // Highest section wins. An item he marked done does not push the client
    // down into a lower section the same day, except dust never hides work.
    const first = candidates.find((c): c is Item => !!c && !isDone(c, done, now));
    const doneAbove = candidates.some((c) => c && isDone(c, done, now) && first && SECTIONS.indexOf(c.section) < SECTIONS.indexOf(first.section) && athensDay(ms(done[c.key].at)) === athensDay(now));
    const mine: Item[] = [];
    if (first && !doneAbove) mine.push(first);
    mine.push(...[...supplierItems(f, now), ...openDeadlines(f, now)].filter((i) => !isDone(i, done, now)));
    // Once per request, under its first line.
    const yn = yachtNote(f);
    if (yn && mine[0] && !mine[0].note) mine[0] = { ...mine[0], note: yn };
    out.push(...mine);
  }
  for (const w of won) out.push(...wonItems(w, now).filter((i) => !isDone(i, done, now)));
  const rank = (i: Item) => SECTIONS.indexOf(i.section);
  return out.sort((a, b) => rank(a) - rank(b) || Number(!!b.late) - Number(!!a.late) || (b.waitingHours ?? 0) - (a.waitingHours ?? 0) || (b.weight ?? 0) - (a.weight ?? 0) || dusty(b) - dusty(a));
}

/** Cards that stand still come before cards that only miss a detail. */
const dusty = (i: Item) => Number(i.section === "dust" && i.sig.startsWith("d"));

export function plannedQuietly(facts: Facts[], items: Item[], now: number): number {
  const shown = new Set(items.map((i) => i.requestId));
  const today = athensDay(now);
  return facts.filter((f) => !shown.has(f.id) && f.planNext && f.planNext >= today).length;
}

/** Which email belongs to this minute, in Athens, whatever the season. */
export function slotFor(nowMs: number): "draft" | "morning" | "evening" | null {
  const t = fmtInZone(nowMs, ATHENS).slice(11);
  const [h, m] = t.split(":").map(Number);
  if (h === 8 && m < 25) return "draft";
  if (h === 8) return "morning";
  if (h === 18) return "evening";
  return null;
}
