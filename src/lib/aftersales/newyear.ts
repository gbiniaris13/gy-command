// src/lib/aftersales/newyear.ts
// 25/12/2026, George: the New Year cards leave by themselves, to the partners
// (central agents, travel advisors, associations, press) and to every client.
//
//   partners  a private settings row (this repository is public: no name and
//             no address of theirs is ever written in the code)
//   clients   the calendar's own "new_year" touches, so "Μην ξαναγράψεις",
//             the opt-outs and "one message a day" hold here too
//
// Each group leaves only when George has switched it on for that year
// (state.auto), only in live mode, only on 1 to 3 January Athens time.
// Never twice: a card is marked as sent BEFORE it goes to Gmail, and the mark
// is taken back only when Gmail refuses it. If the mark cannot be
// saved, the round stops there and nothing more leaves.

import { getSetting } from "@/lib/google-api";
import { sendHelmEmail } from "@/lib/helm/gmail-send";
import { buildCalendar, type Charter, type TouchView } from "./plan";
import { baseText } from "./templates";
import { checkAfterSales } from "./validate";
import { resolveGreetings } from "./names";
import { sendCard, sendCardAs } from "./card";
import { athensToday } from "./dates";
import { readState, updateStateStrict, TEST_INBOX, type AfterSalesState } from "./store";

export const NEW_YEAR_KEY = "new_year_cards_v1";
export type Group = "partners" | "clients";
export type PartnerCard = { key: string; group_el: string; to: string; subject: string; body: string; eyebrow?: string };
export type NewYearSettings = { year: number; partners: PartnerCard[]; exclude: string[] };

export async function newYearSettings(): Promise<NewYearSettings | null> {
  try {
    const x = JSON.parse((await getSetting(NEW_YEAR_KEY)) ?? "null") as NewYearSettings | null;
    return x && Array.isArray(x.partners) ? { ...x, exclude: (x.exclude ?? []).map((e) => e.toLowerCase()) } : null;
  } catch {
    return null;
  }
}

export const autoKey = (g: Group, year: number) => `new_year_${g}_${year}`;
export const partnerTouchId = (p: PartnerCard, year: number) => `partner_new_year|partner:${p.key}|${p.to}|${year}-01-01`;

/** Which groups may leave now. Partners from 10:00 Athens, clients from 16:00
 *  (the morning in New York). Pure, so the tests can hold it to its word. */
export function groupsOpen(state: Pick<AfterSalesState, "mode" | "auto">, today: string, utcHour: number): Group[] {
  if (state.mode !== "live") return [];
  if (!/^\d{4}-01-0[123]$/.test(today)) return [];
  const year = Number(today.slice(0, 4));
  const out: Group[] = [];
  if (state.auto[autoKey("partners", year)] && utcHour >= 8) out.push("partners");
  if (state.auto[autoKey("clients", year)] && utcHour >= 14) out.push("clients");
  return out;
}

/** The clients' cards that are open now, with the words each one opens with.
 *  A text George saved himself in the Lighthouse always wins. */
export async function clientCards(cal: { touches: TouchView[]; charters: Charter[]; lost: Charter[]; network: Charter[] }, exclude: string[]) {
  const byKey = new Map([...cal.charters, ...cal.lost, ...cal.network].map((c) => [c.key, c]));
  const open = cal.touches.filter((t) => t.kind === "new_year" && (t.status === "due" || t.status === "generated") && !t.trade_hint && !exclude.includes(t.person.email.toLowerCase()));
  const who = open
    .map((t) => ({ t, c: byKey.get(t.charter_key)! }))
    .filter((x) => (x.c.lost || x.c.network) && x.c.request_id && x.t.person.name_source !== "george")
    .map((x) => ({ email: x.t.person.email, request_id: x.c.request_id! }));
  const named = await resolveGreetings(who, { maxNew: 250 });
  return open.map((t) => {
    const c = byKey.get(t.charter_key)!;
    if (t.state?.subject && t.state.body) return { t, c, subject: t.state.subject, body: t.state.body, problems: [] as string[] };
    const variant = Math.max(0, c.people.findIndex((x) => x.email === t.person.email));
    const d = baseText("new_year", c, t.person, { variant, due: t.due });
    const lines = d.body.split("\n");
    const greeting = named.get(t.person.email);
    if (greeting) lines[0] = greeting;
    const body = lines.join("\n");
    return { t, c, subject: d.subject, body, problems: checkAfterSales("new_year", { subject: d.subject, body }, { greeting: lines[0], fullName: t.person.full_name }) };
  });
}

async function sendOnce(id: string, to: string, subject: string, body: string, send: () => Promise<{ messageId: string }>): Promise<"sent" | "already" | "failed"> {
  const at = new Date().toISOString();
  let before: AfterSalesState["touches"][string] | undefined;
  let already = false;
  await updateStateStrict((s) => {
    before = s.touches[id];
    if (before?.status === "sent" || before?.status === "skipped") { already = true; return; }
    s.touches[id] = { status: "sent", at, subject, body, sent_to: to };
  });
  if (already) return "already";
  try {
    const r = await send();
    await updateStateStrict((s) => { s.touches[id] = { status: "sent", at, subject, body, sent_to: to, message_id: r.messageId }; }).catch(() => {});
    return "sent";
  } catch (e) {
    // Only a clear refusal from Gmail reopens the card. A dropped connection
    // may mean it left: better one card fewer than the same card twice.
    if (/^gmail \d/.test(String((e as Error)?.message ?? ""))) {
      await updateStateStrict((s) => { if (before) s.touches[id] = before; else delete s.touches[id]; });
    }
    return "failed";
  }
}

export async function runNewYear(opts: { budgetMs?: number } = {}) {
  const started = Date.now();
  const left = () => Date.now() - started < (opts.budgetMs ?? 200_000);
  const state = await readState();
  const today = athensToday();
  const year = Number(today.slice(0, 4));
  const open = groupsOpen(state, today, new Date().getUTCHours());
  if (!open.length) return { skipped: "nothing is open now" };
  const settings = await newYearSettings();
  if (!settings || settings.year !== year) return { skipped: "no New Year list for this year" };

  const sent: string[] = [];
  const failed: string[] = [];
  let remaining = 0;
  const pause = () => new Promise((r) => setTimeout(r, 1000));

  if (open.includes("partners")) {
    for (const p of settings.partners) {
      const id = partnerTouchId(p, year);
      if (state.touches[id]?.status === "sent" || state.touches[id]?.status === "skipped") continue;
      if (!left()) { remaining++; continue; }
      const r = await sendOnce(id, p.to, p.subject, p.body, () => sendCardAs({ to: p.to, subject: p.subject, body: p.body, cardKind: "partner_new_year", eyebrow: p.eyebrow }));
      if (r === "sent") sent.push(p.to);
      if (r === "failed") failed.push(p.to);
      await pause();
    }
  }
  if (open.includes("clients")) {
    const cards = await clientCards(await buildCalendar({ horizonDays: 1, state: await readState() }), settings.exclude);
    for (const x of cards) {
      if (x.problems.length) { failed.push(`${x.t.person.email} (${x.problems[0]})`); continue; }
      if (!left()) { remaining++; continue; }
      const to = x.t.person.email;
      const r = await sendOnce(x.t.id, to, x.subject, x.body, () => sendCard({ to, subject: x.subject, body: x.body, kind: "new_year", us: false }));
      if (r === "sent") sent.push(to);
      if (r === "failed") failed.push(to);
      await pause();
    }
  }
  // One short note to George, only when something happened.
  if (sent.length || failed.length) {
    const lines = [`Έφυγαν ${sent.length} κάρτες Πρωτοχρονιάς.`, remaining ? `Μένουν ${remaining}, φεύγουν μόνες τους στον επόμενο γύρο.` : "", failed.length ? `Δεν στάλθηκαν ή δεν επιβεβαιώθηκαν:\n${failed.join("\n")}` : ""];
    await sendHelmEmail({ to: TEST_INBOX, subject: `Κάρτες Πρωτοχρονιάς: ${sent.length} έφυγαν`, body: lines.filter(Boolean).join("\n\n") }).catch(() => {});
  }
  return { ok: true, sent: sent.length, failed: failed.length, remaining };
}
