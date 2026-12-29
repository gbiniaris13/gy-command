// /api/hooks/app-helm-talk
//
// Talking to a client from George's own app, the Command Center (2026-12-29,
// George: "να κάνει την ίδια δουλειά που κάνει και το The Helm").
//
//   POST { ref, move, … }. The moves:
//     read       what was said, what they asked for, where they are
//     check      looks in Gmail for new answers first
//     ready      the draft that waits, if nothing was said since
//     write      a follow-up is written. NOTHING is sent
//     send       his follow-up leaves, after he pressed Send and said yes
//     writeReply, sendReply   the same for an answer to them
//     writeChat  a short WhatsApp text. NOTHING is sent
//     chat       he sent it from WhatsApp himself: it is kept
//     mac        WhatsApp on his MacBook sends it. macState: how that went
//     count      a call or a message of his was the follow-up of the plan
//     log        he followed up by himself: how, and what was said
//     wait       they asked for time: the day is kept
//     facts, note, paste
//
// Every one of them runs the same code as the Helm's own page: the same
// drafts, the same plan, the same history. A "no" that has a reason answers
// 200 with { ok: false, why }, so that the app can say it in words.
//
// Never leaves: prices, the supplier's text, proposal_json, the house that
// owns a yacht.

import { NextRequest, type NextResponse } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { one } from "@/lib/app-helm";
import { addNote, getMessages, getRequestLight, logHelmMessage, mergePipeline, type HelmMessage } from "@/lib/helm-admin";
import { clientZones, contactWindow } from "@/lib/helm/client-clock";
import { actFollowup } from "@/lib/helm/followup/act";
import { isValidTz } from "@/lib/helm/followup/calendar";
import type { FollowUpResult } from "@/lib/helm/followup/engine";
import { readFollowupSettings } from "@/lib/helm/followup/settings";
import { readyDraft } from "@/lib/helm/morning/ready";
import { savePrepared } from "@/lib/helm/morning/state";
import { extendPlan, readPipeline } from "@/lib/helm/pipeline";
import { captureReplies } from "@/lib/helm/replies";
import { actReply } from "@/lib/helm/reply-act";
import { actWhatsApp } from "@/lib/helm/whatsapp-act";
import { readYachtInMind } from "@/lib/helm/yacht-in-mind";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180; // a draft reads every thread first, as on the Helm's page

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 80_000;
const MAX = { letter: 12_000, chat: 1500, note: 4000, paste: 8000, said: 2000 };
const MAX_WORDS = 80;
const MAX_WORD = 6000;
const HOW = new Set(["call", "whatsapp", "email", "person", "other"]);
const TWICE_MS = 10 * 60_000;

type Asked = Record<string, unknown>;
type Light = NonNullable<Awaited<ReturnType<typeof getRequestLight>>>;
type Said = { ok?: boolean; error?: string; code?: string } & Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const many = (v: unknown, max: number) => text(v).slice(0, max).trim() || null;
const no = (why: string) => answer({ ok: false, why });
const bad = () => answer({ error: "bad_request" }, 400);

/** Runs what the Helm's page runs, and reads its answer. */
async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Said }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Said };
}

// ── What the app reads ─────────────────────────────────────────────────────

function wordOf(m: HelmMessage) {
  const at = moment(m.created_at);
  const said = many(m.body, MAX_WORD);
  if (!at || !said) return [];
  const channel = m.channel ?? "note";
  const from = m.direction === "inbound" ? "them" : m.direction === "outbound" && channel !== "note" ? "me" : "note";
  return [{ id: String(m.id), at, from, channel, text: said }];
}

function talkOf(r: Light, messages: HelmMessage[]) {
  const settings = readFollowupSettings(r.extraction);
  const zones = clientZones(settings.tz, r.client_whatsapp);
  const hours = zones ? contactWindow(zones.zones, Date.now()) : null;
  return {
    words: messages.slice(-MAX_WORDS).flatMap(wordOf),
    brief: many(r.brief, MAX_WORD),
    special: many(r.special_requests, 2000),
    occasion: line(r.occasion, 200),
    mind: readYachtInMind(r.extraction) || null,
    zones: zones?.zones ?? [],
    place: zones?.place ?? null,
    how: zones?.how ?? null,
    hours: hours ? { day: hours.day, athens: hours.athens, theirs: hours.client } : null,
    facts: {
      tz: settings.tz ?? null,
      option: day(settings.option_expires_at),
      early: day(settings.early_booking_deadline),
      pct: settings.early_booking_pct ? Math.round(settings.early_booking_pct) : null,
      date: day(settings.client_followup_date),
      also: settings.extra_emails ?? [],
      whatsapp: settings.whatsapp_ok === true,
    },
    thread: !!r.gmail_thread_id,
  };
}

function draftOf(g: FollowUpResult) {
  const t = g.next_touch;
  const hours = (v: string) => v.replace(/\s*[–-]\s*/g, " to ");
  const slotDay = t.slot ? day(t.slot.athens) : null;
  return {
    made: g.generated_at,
    stands: text(g.snapshot_el),
    temperature: line(g.temperature, 40),
    owes: many(g.we_owe_client, 500),
    touch: text(t.touch_type) || "follow_up",
    channel: text(t.channel) || "email",
    subject: text(t.subject),
    body: text(t.body),
    points: (t.call_talking_points ?? []).map(text).filter(Boolean),
    voice: many(t.voice_note_script, 3000),
    why: many(t.rationale_el, 2000),
    slot: t.slot && slotDay ? { day: slotDay, athens: hours(t.slot.window_athens), theirs: hours(t.slot.window_client) } : null,
    chat: g.whatsapp_companion
      ? { text: text(g.whatsapp_companion.body), hold: g.whatsapp_companion.hold ? many(g.whatsapp_companion.hold_reason_el, 500) : null }
      : null,
    others: (g.alternatives ?? []).filter((a) => text(a.body)).map((a) => ({
      touch: text(a.touch_type) || "follow_up", subject: text(a.subject), body: text(a.body), angle: text(a.angle_el),
      whatsapp: g.whatsapp_companion ? many(a.whatsapp_body, MAX.chat) : null,
    })),
    ahead: (g.forward_plan ?? []).flatMap((p) => { const date = day(p.date); return date ? [{ date, touch: text(p.touch) }] : []; }),
    until: day(g.set_client_requested_followup_date),
    human: g.requires_human ? many(g.requires_human_reason_el, 1000) ?? "Αυτό θέλει εσένα." : null,
    warnings: [...(g.warnings_el ?? []), ...(g.checks ?? [])].map(text).filter(Boolean),
    look: g.phone_channels?.must_confirm ? text(g.phone_channels.note_el) || "Δες το WhatsApp στο κινητό σου πριν στείλεις." : null,
    thread: g.reply_thread?.thread_id ?? null,
    threadSubject: line(g.reply_thread?.subject, 200),
    scenario: g.scenario_code || null,
    heard: g.facts?.last_inbound_at ?? null,
  };
}

/** The request and its conversation as they now stand. */
async function whole(id: string, more: Record<string, unknown> = {}) {
  const [file, r, messages] = await Promise.all([one(id), getRequestLight(id), getMessages(id)]);
  if (!file || !r) return answer({ error: "not_found" }, 404);
  return answer({ ok: true, file, talk: talkOf(r as Light, messages), ...more });
}

// ── What he does ───────────────────────────────────────────────────────────

/** Plans from before November complete themselves, as they do when the Helm's page opens. */
async function complete(id: string) {
  try {
    const r = await getRequestLight(id);
    const fu = r ? extendPlan(readPipeline(r.extraction).fu, r.dates_from ?? null) : null;
    if (fu) await mergePipeline(id, { fu }, { syncFollowUpAt: true });
  } catch { /* the plan that is saved still stands */ }
}

/** The mark the Helm puts in front of what he sent: "[Follow-up 2]", "[Reply]". */
const unmarked = (body: string | null) => (body ?? "").replace(/^\[(Follow-up \d+|Reply)\]\s*/, "").trim();

/** The same letter left a moment ago: the answer was lost on the way, and he pressed again. */
async function alreadyLeft(id: string, letter: string): Promise<boolean> {
  const since = Date.now() - TWICE_MS;
  return (await getMessages(id)).some((m) =>
    m.direction === "outbound" && m.channel === "email" && Date.parse(m.created_at) > since && unmarked(m.body) === letter);
}

/** How a letter went. 500 can also mean that it left and only its record failed. */
async function sent(id: string, r: { status: number; said: Said }) {
  if (r.status === 200) { await complete(id); return whole(id); }
  if (r.said.code === "inbound-since") return no("heard");
  return no(r.status === 400 ? "no_thread" : "unsure");
}

async function act(id: string, r: Light, asked: Asked): Promise<NextResponse> {
  const body = text(asked.body);
  switch (asked.move) {
    case "read":
      return whole(id);

    case "check": {
      const { newReplies } = await captureReplies(id);
      return whole(id, { found: newReplies });
    }

    case "ready": {
      const ready = await readyDraft(id);
      return ready === "not-found" ? answer({ error: "not_found" }, 404) : answer({ ok: true, draft: ready.draft ? draftOf(ready.draft) : null });
    }

    case "write": {
      const { status, said } = await ran(actFollowup(id, { action: "generate", ...(text(asked.instead) ? { different_from: text(asked.instead).slice(0, 600) } : {}) }));
      if (status !== 200) return no("try_again");
      const result = said as unknown as FollowUpResult;
      // It waits in the Helm: if the phone slept meanwhile, the draft is not lost.
      try { await savePrepared(id, { at: result.generated_at, newest: result.facts?.last_inbound_at ?? "", result }); } catch { /* the answer still carries it */ }
      return answer({ ok: true, draft: draftOf(result) });
    }

    case "send": {
      if (!body || body.length > MAX.letter) return bad();
      if (!text(r.client_email)) return no("no_email");
      if (await alreadyLeft(id, body)) return whole(id);
      return sent(id, await ran(actFollowup(id, {
        action: "send", body, subject: text(asked.subject).slice(0, 300), as_new_email: asked.fresh === true, force: asked.force === true,
        thread_id: text(asked.thread) || undefined, generated_at: text(asked.made) || undefined, touch_type: text(asked.touch) || undefined,
        scenario_code: text(asked.scenario) || undefined, draft_body: typeof asked.draft === "string" ? asked.draft : undefined,
        last_inbound_at: text(asked.heard) || undefined,
      })));
    }

    case "writeReply": {
      if (!r.gmail_thread_id) return no("no_thread");
      const { status, said } = await ran(actReply(id, { action: "generate" }));
      if (status !== 200) return no(status === 400 ? "nothing_to_answer" : "try_again");
      return answer({ ok: true, text: text(said.body) });
    }

    case "sendReply": {
      if (!body || body.length > MAX.letter) return bad();
      if (!text(r.client_email)) return no("no_email");
      if (await alreadyLeft(id, body)) return whole(id);
      return sent(id, await ran(actReply(id, { action: "send", body })));
    }

    case "writeChat": {
      const { status, said } = await ran(actWhatsApp(id, {}));
      return status === 200 ? answer({ ok: true, text: text(said.text) }) : no("try_again");
    }

    case "chat": {
      if (!body || body.length > MAX.chat) return bad();
      const { status } = await ran(actFollowup(id, { action: "wa-sent", body }));
      return status === 200 ? whole(id) : no("try_again");
    }

    case "mac": {
      if (!body || body.length > MAX.chat) return bad();
      if (text(r.client_whatsapp).replace(/\D/g, "").length < 8) return no("no_phone");
      const { status, said } = await ran(actFollowup(id, { action: "wa-queue", text: body }));
      return status === 200 ? answer({ ok: true, id: said.id, state: said.status }) : no("try_again");
    }

    case "macState": {
      const { said } = await ran(actFollowup(id, { action: "wa-status", id: text(asked.id) }));
      return answer({ ok: true, state: said.status ?? "unknown", detail: many(said.detail, 300) });
    }

    case "count": {
      const how = text(asked.how);
      if (!HOW.has(how)) return bad();
      // The step he saw, on the day he saw it. If the plan moved meanwhile, he looks again.
      const step = (readPipeline(r.extraction).fu ?? []).findIndex((s) => !s.done_at && s.due === asked.date);
      if (step < 0) return no("changed");
      const { status } = await ran(actFollowup(id, { action: "plan-done", step, how, touch: text(asked.touch) }));
      if (status !== 200) return no("try_again");
      await complete(id);
      return whole(id);
    }

    case "log": {
      const how = text(asked.how);
      if (!HOW.has(how) || body.length > MAX.said) return bad();
      if (r.gmail_thread_id) {
        const { status } = await ran(actFollowup(id, { action: "log", how, note: body }));
        if (status !== 200) return no("try_again");
      } else {
        // The proposal went some other way: there is no thread, and the plan still moves on.
        const step = (readPipeline(r.extraction).fu ?? []).findIndex((s) => !s.done_at);
        if (step >= 0) {
          const { status } = await ran(actFollowup(id, { action: "plan-done", step, how }));
          if (status !== 200) return no("try_again");
          if (body) await addNote(id, body);
        } else {
          await logHelmMessage(id, { direction: "outbound", channel: "note", body: `[Follow-up] (logged by hand · ${how})${body ? `\n\n${body}` : ""}` });
        }
      }
      await complete(id);
      return whole(id);
    }

    case "wait": {
      const date = day(asked.date);
      if (!date) return bad();
      const kept = await ran(actFollowup(id, { action: "fu-settings", client_followup_date: date }));
      const step = (readPipeline(r.extraction).fu ?? []).findIndex((s) => !s.done_at);
      const moved = step < 0 ? kept : await ran(actFollowup(id, { action: "plan-set", step, date }));
      return kept.status === 200 && moved.status === 200 ? whole(id) : no("try_again");
    }

    case "facts": {
      const f = asked.facts as Asked | null;
      if (!f || typeof f !== "object" || Array.isArray(f)) return bad();
      const tz = text(f.tz) || null;
      if (tz && !isValidTz(tz)) return bad();
      const { status } = await ran(actFollowup(id, {
        action: "fu-settings", tz, option_expires_at: day(f.option), early_booking_deadline: day(f.early), early_booking_pct: f.pct ?? null,
        client_followup_date: day(f.date), extra_emails: Array.isArray(f.also) ? f.also : [], whatsapp_ok: f.whatsapp === true,
      }));
      return status === 200 ? whole(id) : no("try_again");
    }

    case "note":
      if (!body || body.length > MAX.note) return bad();
      await addNote(id, body);
      return whole(id);

    case "paste": {
      if (!body || body.length > MAX.paste) return bad();
      const { status } = await ran(actWhatsApp(id, { action: "log", text: body }));
      return status === 200 ? whole(id) : no("try_again");
    }

    default:
      return bad();
  }
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  let asked: Asked;
  try {
    const raw = await req.text();
    const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
    asked = body as Asked;
  } catch {
    return bad();
  }
  const id = String(asked.ref ?? "");
  if (!UUID.test(id)) return bad();

  try {
    const r = await getRequestLight(id);
    if (!r) return answer({ error: "not_found" }, 404);
    return await act(id, r as Light, asked);
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
