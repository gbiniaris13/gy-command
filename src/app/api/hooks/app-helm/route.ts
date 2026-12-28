// /api/hooks/app-helm
//
// The Helm, for George's own app, the Command Center (2026-12-28, George:
// "να κάνω την ίδια δουλειά και να μπορώ και από το Mac και από το iPhone μου").
//
//   GET   every request, as the Helm list shows it: stage, dates, the follow-up
//         plan, what the client opened, his notes, the booking.
//   POST  one of his moves on one request:
//           done   {step, due, how}   a follow-up was made
//           day    {step, due, date}  another day for a follow-up
//           plan   {}                 suggest the days, when none is waiting
//           stage  {stage}            where it stands
//           lost   {why}              lost, always with the reason
//           notes  {notes}            his own notes
//         The answer is the request as it now stands.
//
// The moves write what the Helm's own page writes, with the same functions
// (api/helm/[id]/followup and api/helm/[id]). Nothing here sends anything to a
// client, creates a request or deletes one.
//
// Never leaves: the house that owns a yacht, prices, the brief, the supplier's
// text, proposal_json. The columns are named one by one.

import { NextRequest } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { logHelmMessage, mergePipeline, updateRequest } from "@/lib/helm-admin";
import { helmDisplayName } from "@/lib/helm/addressing";
import { readBooking } from "@/lib/helm/booking";
import { readFollowupSettings } from "@/lib/helm/followup/settings";
import { emailsByAddress, emailsForRequests, signalsFromSalon, type HelmEmail, type SalonJson } from "@/lib/helm/live";
import {
  extendPlan, isFlexibleWindow, readPipeline, replanKeepingHistory, suggestFollowUps, yachtLabel, type FuStep,
} from "@/lib/helm/pipeline";
import { refCode } from "@/lib/helm/refcode";
import { notARequest } from "@/lib/logbook";
import { phoneCountry } from "@/lib/phone-country";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

const MAX_ROWS = 1000;
const MAX_YACHTS = 40; // the longest proposal so far had 36
const MAX_LETTERS = 20;
const MAX_LINKS = 6;
const MAX_NOTES = 4000; // what the Helm's own page keeps
const MAX_BODY = 30_000;

const YACHTS = Array.from({ length: MAX_YACHTS }, (_, i) =>
  `n${i}:extraction->yachts->${i}->vessel_name->>value, t${i}:extraction->yachts->${i}->vessel_type->>value`).join(", ");
const COLUMNS =
  "id, created_at, status, request_type, client_name, client_surname, client_email, client_whatsapp, " +
  "party_size, budget, dates_from, dates_to, area, " +
  `salon:extraction->salon, pipeline:extraction->pipeline, booking:extraction->booking, ${YACHTS}`;
// Read only to leave a row out. They never go out themselves.
const ONLY_TO_EXCLUDE = "brief, lost_reason";

type Row = Record<string, unknown> & {
  id: string;
  created_at: string;
  status: string | null;
  client_email: string | null;
  client_whatsapp: string | null;
};

const EMAIL = /[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAGES = new Set(["new", "drafted", "sent", "in_conversation", "negotiating", "won"]);
const FOLLOWED = new Set(["sent", "in_conversation", "negotiating"]);
const HOW = new Set(["call", "whatsapp", "email"]);
// The same reasons and the same words as dashboard/helm/lost-reason.tsx, which
// After sales reads.
const LOST: Record<string, string> = {
  budget: "Budget",
  silence: "Σιωπή, δεν απάντησε",
  short: "Ήθελε ημερήσιο ή λίγες μέρες",
  dates: "Ημερομηνίες ή διαθεσιμότητα",
  plans: "Άλλαξαν σχέδια ή προορισμό",
  broker: "Έκλεισε με άλλον broker",
  personal: "Προσωπικοί λόγοι",
  scope: "Εκτός αντικειμένου (περιοχή, φουσκωτό, transfers)",
};

/** The plan as the app draws it. Its number is the step's place in the saved plan. */
function planOf(fu: FuStep[] | undefined) {
  const steps = Array.isArray(fu) ? fu : [];
  // Before August 2026 a step did not say what it is: the last one was the goodbye.
  const old = steps.length > 0 && steps.every((s) => !s.kind);
  return steps.flatMap((s, number) => {
    const due = day(s.due);
    if (!due) return [];
    const kind = s.kind ?? (old && number === steps.length - 1 ? "bye" : "nudge");
    return [{ number, kind, due, done: s.done_at ? moment(s.done_at) ?? `${due}T09:00:00.000Z` : null, how: line(s.how, 40) }];
  });
}

function letterOf(e: HelmEmail, index: number) {
  const sent = moment(e.at);
  if (!sent) return [];
  return [{
    id: `${index}-${sent}`,
    subject: line(e.subject, 120) ?? "(no subject)",
    sent,
    state: e.state,
    opens: e.opens,
    last: moment(e.lastOpenAt),
    links: e.clicks.slice(0, MAX_LINKS).map((c) => c.url),
  }];
}

function forTheApp(r: Row, emails: HelmEmail[]) {
  const from = day(r.dates_from);
  const to = day(r.dates_to);
  const nights = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) : null;
  const name = helmDisplayName({ client_name: r.client_name as string, client_surname: r.client_surname as string });
  const country = phoneCountry(r.client_whatsapp);
  const pipeline = readPipeline({ pipeline: r.pipeline });
  const salon = (r.salon ?? null) as SalonJson;
  const seen = signalsFromSalon(salon);
  const booking = readBooking(r.booking);
  return {
    ref: String(r.id),
    code: refCode(r.created_at),
    stage: r.status || "new",
    agent: r.request_type === "travel_agent",
    name: name === "(unnamed)" ? null : line(name, 120),
    flag: country?.flag || null,
    country: country?.country || null,
    email: (r.client_email ?? "").match(EMAIL)?.[0].toLowerCase() ?? null,
    phone: line(r.client_whatsapp, 40),
    received: moment(r.created_at) ?? "2026-01-01T00:00:00.000Z",
    sent: moment(pipeline.sent_at),
    guests: line(r.party_size, 200),
    budget: line(r.budget, 200),
    area: line(r.area, 300),
    from,
    to,
    // "Some week between these days", not a charter of thirty nights.
    window: isFlexibleWindow(nights),
    yachts: Array.from({ length: MAX_YACHTS }, (_, i) => line(yachtLabel(r[`n${i}`] as string, r[`t${i}`] as string), 80))
      .filter((y): y is string => !!y),
    plan: planOf(pipeline.fu),
    notes: typeof pipeline.notes === "string" ? pipeline.notes : "",
    edition: salon
      ? {
          opens: seen.salonViews,
          last: moment(seen.salonLastAt),
          time: seen.dwellAll.slice(0, MAX_YACHTS).map(([yacht, seconds]) => ({ yacht, seconds: Math.round(seconds) })),
          interest: line(seen.interest, 80),
          hold: line(seen.holdYacht, 80),
          held: moment(seen.holdAt),
        }
      : null,
    letters: emails.slice(0, MAX_LETTERS).flatMap(letterOf),
    booking: { yacht: line(booking.vessel, 80), payment: booking.payment_status, papers: booking.documents.length },
  };
}

/** The rows as the Helm holds them. One second try: a read that fails for half a second is not an answer. */
async function read(narrow?: { id: string } | { email: string }): Promise<Row[]> {
  for (let attempt = 0; ; attempt++) {
    let q = createServiceClient().from("helm_requests").select(`${COLUMNS}, ${ONLY_TO_EXCLUDE}`);
    if (narrow && "id" in narrow) q = q.eq("id", narrow.id);
    if (narrow && "email" in narrow) q = q.eq("client_email", narrow.email);
    const { data, error } = await q.order("created_at", { ascending: false }).order("id", { ascending: true }).limit(MAX_ROWS);
    if (!error) return (data ?? []) as unknown as Row[];
    if (attempt >= 1) throw new Error(error.message);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** What left for each of them by email. The list must stand even when this part cannot be read. */
async function letters(rows: Row[]): Promise<Record<string, HelmEmail[]>> {
  try {
    return emailsForRequests(rows.map((r) => ({ id: r.id, client_email: r.client_email, created_at: r.created_at })), await emailsByAddress());
  } catch {
    return {};
  }
}

export async function GET(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;
  try {
    const all = await read();
    const emails = await letters(all);
    // A test, a row of his own or somebody selling something is not a client.
    const rows = all.filter((r) => !notARequest(r));
    return answer({ ok: true, files: rows.map((r) => forTheApp(r, emails[r.id] ?? [])) });
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  let asked: Record<string, unknown>;
  try {
    const raw = await req.text();
    const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return answer({ error: "bad_request" }, 400);
    asked = body as Record<string, unknown>;
  } catch {
    return answer({ error: "bad_request" }, 400);
  }
  const id = String(asked.ref ?? "");
  if (!UUID.test(id)) return answer({ error: "bad_request" }, 400);

  try {
    const row = (await read({ id }))[0];
    if (!row) return answer({ error: "not_found" }, 404);
    const status = await move(row, asked);
    if (status !== 200) return answer({ error: status === 409 ? "changed" : "bad_request" }, status);

    const now = (await read({ id }))[0];
    if (!now) return answer({ error: "not_found" }, 404);
    // A returning client's letters are shared out among their requests, so all of theirs are read.
    const theirs = now.client_email ? await read({ email: now.client_email }) : [now];
    const emails = await letters(theirs);
    return answer({ ok: true, file: forTheApp(now, emails[id] ?? []) });
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}

/** Does it, and says how it went: 200, 400 for a move that makes no sense, 409 when the plan is no longer the one he saw. */
async function move(row: Row, asked: Record<string, unknown>): Promise<200 | 400 | 409> {
  const id = row.id;
  const pipeline = readPipeline({ pipeline: row.pipeline });
  const from = typeof row.dates_from === "string" ? row.dates_from : null;

  switch (asked.move) {
    case "stage": {
      const stage = String(asked.stage ?? "");
      if (!STAGES.has(stage)) return 400;
      if (stage !== row.status) await updateRequest(id, { status: stage });
      return 200;
    }

    case "lost": {
      const why = String(asked.why ?? "");
      if (!Object.hasOwn(LOST, why)) return 400;
      await updateRequest(id, { status: "lost", lost_reason: `[${why}] ${LOST[why]}` });
      return 200;
    }

    case "notes": {
      // Refused, never cut: he would lose the end of what he wrote without knowing.
      if (typeof asked.notes !== "string" || asked.notes.length > MAX_NOTES) return 400;
      await mergePipeline(id, { notes: asked.notes });
      return 200;
    }

    case "plan": {
      if (!FOLLOWED.has(row.status ?? "")) return 400;
      if (pipeline.fu?.some((s) => !s.done_at)) return 200; // one is already waiting
      const { data } = await createServiceClient().from("helm_requests").select("followup:extraction->followup, last_activity_at").eq("id", id).maybeSingle();
      const more = (data ?? {}) as { followup?: unknown; last_activity_at?: string | null };
      const sentAt = pipeline.sent_at || more.last_activity_at || new Date().toISOString();
      const settings = readFollowupSettings({ followup: more.followup });
      const opts = { tz: settings.tz, phone: row.client_whatsapp ?? null, earlyBookingDeadline: settings.early_booking_deadline };
      const fu = pipeline.fu?.length
        ? replanKeepingHistory(pipeline.fu, from, undefined, { ...opts, sentAtIso: sentAt })
        : suggestFollowUps(sentAt, from, opts);
      await mergePipeline(id, { fu, sent_at: sentAt }, { syncFollowUpAt: true });
      return 200;
    }

    case "day": {
      const step = stepOf(pipeline.fu, asked);
      const date = day(asked.date);
      if (!date) return 400;
      if (!step) return 409;
      // A day he sets by hand is his decision: the automatic re-plan never moves it.
      step.fu[step.at] = { ...step.fu[step.at], due: date, manual: true };
      await mergePipeline(id, { fu: step.fu }, { syncFollowUpAt: true });
      return 200;
    }

    case "done": {
      const how = String(asked.how ?? "");
      if (!HOW.has(how)) return 400;
      const step = stepOf(pipeline.fu, asked);
      if (!step) return 409;
      const it = step.fu[step.at];
      if (it.done_at) return 200; // the first answer was lost on the way: it is done already
      step.fu[step.at] = { ...it, done_at: new Date().toISOString(), how };
      // The plan completes itself, as it does when the Helm's page opens.
      const fu = extendPlan(step.fu, from) ?? step.fu;
      await mergePipeline(id, { fu }, { syncFollowUpAt: true });
      const label = it.kind === "bye" ? "final courtesy note" : it.kind === "reopen" ? "re-opening near the charter" : `follow-up ${step.at + 1}`;
      try {
        await logHelmMessage(id, { direction: "outbound", channel: "note", body: `[Follow-up ${step.at + 1}] done (${how}) - ${label}` });
        await createServiceClient().from("helm_requests").update({ last_activity_at: new Date().toISOString() }).eq("id", id);
      } catch { /* the history is best-effort: the tick itself is saved */ }
      return 200;
    }

    default:
      return 400;
  }
}

/** The step he pressed, only while it still stands where he saw it, on the day he saw. */
function stepOf(plan: FuStep[] | undefined, asked: Record<string, unknown>): { fu: FuStep[]; at: number } | null {
  const at = Number(asked.step);
  if (!Array.isArray(plan) || asked.step === "" || !Number.isInteger(at) || at < 0 || at >= plan.length) return null;
  return plan[at].due === asked.due ? { fu: [...plan], at } : null;
}
