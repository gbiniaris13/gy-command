// src/lib/app-helm.ts
// One request of the Helm as George's own app reads it. Used by the doors
// api/hooks/app-helm and api/hooks/app-helm-talk.
//
// Never leaves: the house that owns a yacht, prices, the supplier's text,
// proposal_json. The columns are named one by one.

import { day, line, moment } from "@/lib/app-door";
import { helmDisplayName } from "@/lib/helm/addressing";
import { readBooking } from "@/lib/helm/booking";
import { emailsByAddress, emailsForRequests, signalsFromSalon, type HelmEmail, type SalonJson } from "@/lib/helm/live";
import { isFlexibleWindow, readPipeline, yachtLabel, type FuStep } from "@/lib/helm/pipeline";
import { refCode } from "@/lib/helm/refcode";
import { phoneCountry } from "@/lib/phone-country";
import { createServiceClient } from "@/lib/supabase-server";

const MAX_ROWS = 1000;
const MAX_YACHTS = 40; // the longest proposal so far had 36
const MAX_LETTERS = 20;
const MAX_LINKS = 6;

const YACHTS = Array.from({ length: MAX_YACHTS }, (_, i) =>
  `n${i}:extraction->yachts->${i}->vessel_name->>value, t${i}:extraction->yachts->${i}->vessel_type->>value`).join(", ");
const COLUMNS =
  "id, created_at, status, request_type, client_name, client_surname, client_email, client_whatsapp, " +
  "party_size, budget, dates_from, dates_to, area, " +
  `salon:extraction->salon, pipeline:extraction->pipeline, booking:extraction->booking, ${YACHTS}`;
// Read only to leave a row out. They never go out themselves.
const ONLY_TO_EXCLUDE = "brief, lost_reason";

export type Row = Record<string, unknown> & {
  id: string;
  created_at: string;
  status: string | null;
  client_email: string | null;
  client_whatsapp: string | null;
};

const EMAIL = /[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/;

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

export function forTheApp(r: Row, emails: HelmEmail[]) {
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
export async function read(narrow?: { id: string } | { email: string }): Promise<Row[]> {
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
export async function letters(rows: Row[]): Promise<Record<string, HelmEmail[]>> {
  try {
    return emailsForRequests(rows.map((r) => ({ id: r.id, client_email: r.client_email, created_at: r.created_at })), await emailsByAddress());
  } catch {
    return {};
  }
}

/** One request as it now stands, or null. */
export async function one(id: string) {
  const now = (await read({ id }))[0];
  if (!now) return null;
  // A returning client's letters are shared out among their requests, so all of theirs are read.
  const theirs = now.client_email ? await read({ email: now.client_email }) : [now];
  const emails = await letters(theirs);
  return forTheApp(now, emails[id] ?? []);
}
