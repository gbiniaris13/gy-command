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
import { answer, day, refusal } from "@/lib/app-door";
import { forTheApp, letters, one, read, type Row } from "@/lib/app-helm";
import { logHelmMessage, mergePipeline, updateRequest } from "@/lib/helm-admin";
import { readFollowupSettings } from "@/lib/helm/followup/settings";
import {
  extendPlan, readPipeline, replanKeepingHistory, suggestFollowUps, type FuStep,
} from "@/lib/helm/pipeline";
import { notARequest } from "@/lib/logbook";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

const MAX_NOTES = 4000; // what the Helm's own page keeps
const MAX_BODY = 30_000;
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

    const file = await one(id);
    return file ? answer({ ok: true, file }) : answer({ error: "not_found" }, 404);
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
