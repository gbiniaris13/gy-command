// /api/hooks/app-helm-proposal
//
// The proposal of a request in George's own app, the Command Center
// (2026-12-29): the review of every yacht, the edition, the letter that
// carries it.
//
//   POST { ref, move, … }. The moves:
//     read        the review, what was made, the letter, the editions
//     lists       the words the screens choose from
//     price       the review with his changes in it, worked out, not saved
//     split       a week over two seasons, day by day
//     save        his changes, in the draft the browser opens too
//     cover       which yacht leads. null: none
//     book        a yacht as reviewed, into the Fleet Book
//     extract     every yacht of the supplier's emails, from the beginning
//     more        another supplier's yachts, added at the end
//     missing     the yachts the emails name and no card has
//     generate    saves, then writes the letter and makes the PDF
//     preview     addresses he can open: the PDF, and the client's own page
//     share       the link and the words for the client
//     send        the letter leaves. Only here
//     check       new replies
//     newEdition  another supplier's yachts, for the same client
//     stage       where the request stands, with his note
//
// `was` is the mark of what he saw. When the review is no longer that,
// nothing is written: "changed". Each move runs the Helm's own code.

import { NextRequest, type NextResponse } from "next/server";
import { answer, refusal } from "@/lib/app-door";
import { one } from "@/lib/app-helm";
import { getMessages, getRequestLight, updateRequest } from "@/lib/helm-admin";
import { staffSig } from "@/lib/email-tracking";
import {
  aroundOf, besideDraft, changed, draftOf, extractionOf, faceOf, isAgent, madeOf, markOf, payloadOf, reviewOf, waiting, type Light, type Review,
} from "@/lib/helm/app-proposal";
import { actExtract, actExtractMore, actExtractPicked } from "@/lib/helm/extract-act";
import { actGenerate } from "@/lib/helm/generate-act";
import { actNewEdition } from "@/lib/helm/new-edition-act";
import { feeLabel, pricedSeasonalRates } from "@/lib/helm/seasonal";
import { prorateSeasonsTotal } from "@/lib/helm/pricing";
import { captureReplies } from "@/lib/helm/replies";
import { CHARTER_TYPES, COVER_LINE_MAX, keepOnly, NOTE_MAX, suggestedTerms, TIERS, WEEK_LIMITS, type Row } from "@/lib/helm/review";
import { actSend } from "@/lib/helm/send-act";
import { actShareLink } from "@/lib/helm/share-link-act";
import { DEFAULT_SNIPPETS, SNIPPET_CATEGORIES } from "@/lib/helm/snippets";
import { getSignedProposalUrl } from "@/lib/helm/storage";
import { actYachts } from "@/lib/helm/yachts-act";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // a new edition reads every yacht of the email, as on the Helm's page

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 600_000;
const MAX = { letter: 20_000, subject: 300, supplier: 400_000, note: 1000, names: 4000, says: 700 };
const TWICE_MS = 10 * 60_000;
const PDF_SECONDS = 15 * 60;
const ACTOR = "george@georgeyachts.com";
const STAGES = new Set(["new", "drafted", "sent", "in_conversation", "negotiating", "won", "lost"]);
// The same reasons and the same words as dashboard/helm/lost-reason.tsx.
const LOST = new Map([
  ["budget", "Budget"], ["silence", "Σιωπή, δεν απάντησε"], ["short", "Ήθελε ημερήσιο ή λίγες μέρες"], ["dates", "Ημερομηνίες ή διαθεσιμότητα"],
  ["plans", "Άλλαξαν σχέδια ή προορισμό"], ["broker", "Έκλεισε με άλλον broker"], ["personal", "Προσωπικοί λόγοι"],
  ["scope", "Εκτός αντικειμένου (περιοχή, φουσκωτό, transfers)"],
]);

type Asked = Record<string, unknown>;
type Said = { error?: string } & Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const no = (why: string, more: Record<string, unknown> = {}) => answer({ ok: false, why, ...more });
const bad = () => answer({ error: "bad_request" }, 400);
const gone = () => answer({ error: "not_found" }, 404);

/** Some yachts were just added at the end: his cards stay as they are, the new ones open fresh. */
const afterOf = (asked: Asked) => (asked.after === "add" ? "add" : undefined);

/** Runs what the Helm's page runs, and reads its answer. */
async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Said; says: string }> {
  const r = await reply;
  const said = (await r.json().catch(() => ({}))) as Said;
  return { status: r.status, said, says: text(said.error).slice(0, MAX.says) };
}

/** The proposal as it now stands. */
async function stands(id: string, after?: "add") {
  const [file, r] = await Promise.all([one(id), getRequestLight(id)]);
  return file && r ? { file, review: faceOf(reviewOf(r as Light, after), r as Light), ...aroundOf(r as Light) } : null;
}
async function whole(id: string, more: Record<string, unknown> = {}, after?: "add") {
  const now = await stands(id, after);
  return now ? answer({ ok: true, ...now, ...more }) : gone();
}
/** It is not what he saw: nothing was written, and this is what stands. */
const moved = async (id: string) => no("changed", { now: await stands(id) });

// ── One at a time ──────────────────────────────────────────────────────────
// A slow move leaves a line in `settings` while it runs. The key is the
// table's own, so of two taps together only one can write it.

const markKey = (id: string, job: string) => `app_proposal_${job}:${id}`;

/** true: it is ours to do. "busy": it is being done. "unsure": it was begun and never came back. */
async function begin(id: string, job: string, runsMs: number, again = false): Promise<true | "busy" | "unsure"> {
  const db = createServiceClient(), key = markKey(id, job), now = new Date();
  const { error } = await db.from("settings").insert({ key, value: "running", updated_at: now.toISOString() });
  if (!error) return true;
  if (error.code !== "23505") throw new Error(error.message);
  const { data } = await db.from("settings").select("value, updated_at").eq("key", key).maybeSingle();
  if (!data) return "busy"; // it finished this very moment: he presses again
  const age = now.getTime() - Date.parse(String(data.updated_at));
  if (data.value === "running" && age < runsMs) return "busy";
  if (age < TWICE_MS && !again) return "unsure";
  const { data: took } = await db.from("settings").update({ value: "running", updated_at: now.toISOString() })
    .eq("key", key).eq("updated_at", data.updated_at).select("key");
  return took?.length ? true : "busy";
}
async function finish(id: string, job: string, unsure = false) {
  const db = createServiceClient(), key = markKey(id, job);
  try {
    if (unsure) await db.from("settings").update({ value: "unsure" }).eq("key", key);
    else await db.from("settings").delete().eq("key", key);
  } catch { /* it goes stale by itself */ }
}

// ── The draft ──────────────────────────────────────────────────────────────

type Kept = { is: "saved"; r: Light; review: Review } | { is: "changed" | "bad" | "gone" | "nothing" };

/** His changes over what stands now. Written only if nobody wrote in between:
 *  a client opening the edition writes on the same row, and must not be lost. */
async function keep(id: string, asked: Asked, exact = false, after: "extract" | "add" | undefined = afterOf(asked)): Promise<Kept> {
  for (let turn = 0; turn < 4; turn++) {
    const r = (await getRequestLight(id)) as Light | null;
    if (!r) return { is: "gone" };
    const was = reviewOf(r), from = after ? reviewOf(r, after) : was;
    if (!from.rows.length) return { is: "nothing" };
    const review = changed(from, asked.edits);
    if (!review) return { is: "bad" };
    const same = !after && markOf(review) === markOf(was), seen = asked.was === markOf(from) || (!!after && asked.was === undefined);
    // Already so: the first answer was lost on the way. `exact`: something leaves on it, so he must have seen all of it.
    if (!seen && !(same && asked.edits && !exact)) return { is: "changed" };
    if (same && (r.review_draft || !asked.edits)) return { is: "saved", r, review };

    const beside = besideDraft(was, review, isAgent(r)), now = new Date().toISOString();
    const patch = {
      review_draft: draftOf(review),
      ...(Object.keys(beside).length ? { extraction: { ...extractionOf(r), ...beside } } : {}),
      updated_at: now, last_activity_at: now,
    };
    const write = createServiceClient().from("helm_requests").update(patch).eq("id", id);
    const { data, error } = await (r.updated_at ? write.eq("updated_at", r.updated_at) : write.is("updated_at", null)).select("id");
    if (error) throw new Error(error.message);
    if (data?.length) return { is: "saved", r: { ...r, ...patch } as Light, review };
  }
  throw new Error("busy row");
}
const unkept = (id: string, k: Exclude<Kept, { is: "saved" }>) =>
  k.is === "bad" ? bad() : k.is === "gone" ? gone() : k.is === "nothing" ? no("nothing_extracted") : moved(id);

// ── Sending ────────────────────────────────────────────────────────────────

const flat = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** The same letter left a moment ago. The server may have added the link under it. */
async function alreadyLeft(id: string, letter: string): Promise<boolean> {
  const since = Date.now() - TWICE_MS;
  return (await getMessages(id)).some((m) =>
    m.direction === "outbound" && m.channel === "email" && Date.parse(m.created_at) > since && flat(m.body).startsWith(flat(letter)));
}

async function send(id: string, r: Light, asked: Asked): Promise<NextResponse> {
  const letter = text(asked.body), subject = text(asked.subject);
  if (!letter || letter.length > MAX.letter || subject.length > MAX.subject) return bad();
  if (!text(r.client_email)) return no("no_email");
  if (!r.proposal_pdf_path) return no("no_pdf");
  if (asked.made !== madeOf(r)) return moved(id);
  // Who he saw it going to. The address may have been changed on the other screen.
  if (text(asked.to).toLowerCase() !== text(r.client_email).toLowerCase()) return moved(id);
  const again = asked.again === true;
  if (!again && (await alreadyLeft(id, letter))) return whole(id, { already: true });

  const turn = await begin(id, "send", 90_000, again);
  if (turn !== true) return no(turn);
  // The tap before this one may have finished while we asked.
  if (!again && (await alreadyLeft(id, letter))) { await finish(id, "send"); return whole(id, { already: true }); }
  let went;
  try { went = await ran(actSend(id, { subject, body: letter })); } catch (e) { await finish(id, "send", true); throw e; }
  if (went.status === 200) { await finish(id, "send"); return whole(id, { already: false }); }
  // Refused before it was handed to Gmail, or by Gmail itself: it did not leave.
  if (went.status !== 500 || /^(gmail send 4\d\d|storage download failed|Gmail not connected|Token refresh failed)/.test(went.says)) {
    await finish(id, "send");
    return no(went.status === 413 ? "too_heavy" : "not_sent", { says: went.says });
  }
  await finish(id, "send", true);
  return no("unsure", { says: went.says });
}

// ── What he does ───────────────────────────────────────────────────────────

async function act(id: string, r: Light, asked: Asked): Promise<NextResponse> {
  switch (asked.move) {
    case "read":
      return whole(id, {}, afterOf(asked));

    case "price": {
      const review = changed(reviewOf(r, afterOf(asked)), asked.edits);
      if (!review) return bad();
      if (asked.keepOnly === undefined) return answer({ ok: true, review: faceOf(review, r) });
      const typed = text(asked.keepOnly);
      if (!typed || typed.length > MAX.names || review.kind !== "combined") return bad();
      const kept = keepOnly(review.rows as Row[], review.cards, typed);
      return kept ? answer({ ok: true, review: faceOf({ ...review, rows: kept.rows }, r), says: kept.says }) : bad();
    }

    case "split": {
      const review = reviewOf(r), card = review.cards[Number(asked.index)];
      const given = Array.isArray(asked.rows) ? (asked.rows as Asked[]) : [];
      const seasons = pricedSeasonalRates(card?.seasonal_rates);
      if (!card || given.length !== seasons.length || !given.every((x) => x && typeof x.daily === "string" && typeof x.days === "string")) return bad();
      const rows = given.map((x) => ({ daily: String(x.daily), days: String(x.days) }));
      const total = prorateSeasonsTotal(rows), days = rows.reduce((n, x) => n + (Number(x.days) || 0), 0);
      return answer({
        ok: true, total, says: feeLabel(total), days, usual: days === 7, can: total > 0,
        rows: rows.map((x) => feeLabel((Number(x.daily) || 0) * (Number(x.days) || 0))),
      });
    }

    case "save": {
      const k = await keep(id, asked);
      return k.is === "saved" ? whole(id) : unkept(id, k);
    }

    case "cover": {
      const review = reviewOf(r), i = asked.index;
      if (review.kind !== "combined" || (i !== null && (typeof i !== "number" || !review.rows[i]))) return bad();
      if (review.cover === i) return whole(id);
      if (asked.was !== markOf(review)) return moved(id);
      const { status } = await ran(actYachts(id, i === null ? { action: "unfeature" } : { action: "feature", index: i }, ACTOR));
      return status === 200 ? whole(id) : no("try_again");
    }

    case "book": {
      const i = asked.index;
      if (r.mode !== "combined" || typeof i !== "number" || !Number.isInteger(i)) return bad();
      const k = await keep(id, asked, true); // the card as it stands goes first
      if (k.is !== "saved") return unkept(id, k);
      if (!k.review.rows[i]) return bad();
      const { status, says } = await ran(actYachts(id, { action: "save-dossier", index: i }, ACTOR));
      return status === 200 ? whole(id) : no("refused", { says, now: await stands(id) });
    }

    case "extract":
    case "more":
    case "missing": {
      const letter = text(asked.text), all = asked.move === "extract";
      if (asked.move === "more" && (!letter || letter.length > MAX.supplier)) return bad();
      if (!all && r.mode !== "combined") return bad();
      const turn = await begin(id, "yachts", maxDuration * 1000, true);
      if (turn !== true) return no("busy");
      try {
        // From the beginning: the cards go, but only the ones he saw. Added: what he has on the cards is kept first.
        if (all) { if (asked.was !== markOf(reviewOf(r))) return moved(id); }
        else { const k = await keep(id, asked, true); if (k.is !== "saved") return unkept(id, k); }
        const { status, said, says } = await ran(
          all ? actExtract(id) : asked.move === "more" ? actExtractMore(id, { text: letter }) : actExtractPicked(id, { useImported: true, missingOnly: true }));
        if (status !== 200) return no(status === 400 ? "refused" : "failed", { says, now: await stands(id) });
        // The draft follows the cards at once, as the browser's does.
        await keep(id, {}, false, all ? "extract" : "add");
        const lost = (said.reconciliation as { missing?: unknown } | null)?.missing;
        return whole(id, all ? {} : {
          added: Number(said.added) || 0,
          names: Array.isArray(said.names) ? said.names.map(String) : [],
          missing: Array.isArray(lost) ? lost.map(String) : [],
          note: text(said.note) || null,
        });
      } finally {
        await finish(id, "yachts");
      }
    }

    case "generate": {
      if (asked.made !== madeOf(r)) return moved(id);
      const turn = await begin(id, "generate", maxDuration * 1000, true);
      if (turn !== true) return no("busy");
      try {
        const k = await keep(id, asked, true);
        if (k.is !== "saved") return unkept(id, k);
        const wait = waiting(k.review, !!k.r.client_surname);
        if (wait.blocks.length) return no("not_ready", { now: await stands(id) });
        const { status, says } = await ran(actGenerate(id, payloadOf(k.review)));
        // Generate keeps cleared terms as null, and the extractor's suggestion would come back in their place.
        if (status === 200 && !Object.values(k.review.terms).some((v) => v.trim()) && extractionOf(k.r).suggested_terms) await clearTerms(id);
        if (status === 200) return whole(id);
        return status === 404 ? gone() : no(status === 400 ? "refused" : "failed", { says, now: await stands(id) });
      } finally {
        await finish(id, "generate");
      }
    }

    case "preview": {
      if (!r.proposal_pdf_path) return no("no_pdf");
      const { data } = await createServiceClient().from("helm_requests")
        .select("kind:proposal_json->>mode, white:proposal_json->white_label").eq("id", id).maybeSingle();
      const what = (data ?? {}) as { kind?: unknown; white?: unknown };
      const paged = !isAgent(r) && what.kind === "combined" && !what.white;
      const link = paged ? await ran(actShareLink(id)) : null;
      return answer({
        ok: true,
        pdf: await getSignedProposalUrl(r.proposal_pdf_path, PDF_SECONDS),
        seconds: PDF_SECONDS,
        // Marked as the house's own visit: it is not counted as the client's.
        page: link?.status === 200 ? `${link.said.url}?gs=${encodeURIComponent(staffSig(id))}` : null,
        whiteLabel: isAgent(r) || !!what.white,
      });
    }

    case "share": {
      const { status, said } = await ran(actShareLink(id));
      if (status !== 200) return no(status === 400 ? "no_pdf" : "try_again");
      const phone = text(said.whatsapp), message = text(said.message);
      return answer({
        ok: true, url: text(said.url), message, phone: phone || null,
        whatsapp: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
        file: isAgent(r) ? { url: await getSignedProposalUrl(r.proposal_pdf_path!, PDF_SECONDS), name: "Charter_Proposal.pdf" } : null,
      });
    }

    case "send":
      return send(id, r, asked);

    case "check": {
      const { newReplies } = await captureReplies(id);
      return whole(id, { found: newReplies });
    }

    case "newEdition": {
      const around = aroundOf(r), imported = asked.imported === true, letter = text(asked.text);
      if (typeof asked.keep !== "boolean" || letter.length > MAX.supplier || (!imported && !letter)) return bad();
      if (!around.edition.can) return no("not_yet");
      if (asked.edition !== around.edition.no) return moved(id);
      const turn = await begin(id, "yachts", maxDuration * 1000, true);
      if (turn !== true) return no("busy");
      try {
        const { status, said, says } = await ran(actNewEdition(id, { text: imported ? "" : letter, keep: asked.keep, useImported: imported }));
        if (status === 200) {
          if (asked.keep) await keep(id, {}, false, "add");
          return whole(id, { added: Number(said.added) || 0, total: Number(said.total) || 0 });
        }
        return no(status === 400 ? "refused" : "failed", { says });
      } finally {
        await finish(id, "yachts");
      }
    }

    case "stage": {
      const to = text(asked.to), note = text(asked.note), why = text(asked.why);
      if (!STAGES.has(to) || note.length > MAX.note || (to === "lost" && !LOST.has(why))) return bad();
      const patch: Record<string, unknown> = { status: to };
      if (to === "lost") patch.lost_reason = `[${why}] ${LOST.get(why)}${note ? ` · ${note}` : ""}`;
      if (to === "won" && note) patch.won_reason = note;
      if (Object.entries(patch).every(([k, v]) => (r as unknown as Asked)[k] === v)) return whole(id);
      if (asked.from !== r.status) return moved(id);
      await updateRequest(id, patch);
      return whole(id);
    }

    default:
      return bad();
  }
}

/** Cleared terms stay cleared. */
async function clearTerms(id: string) {
  try {
    const r = (await getRequestLight(id)) as Light | null;
    if (!r?.updated_at || extractionOf(r).terms) return;
    await createServiceClient().from("helm_requests").update({ extraction: { ...extractionOf(r), terms: {} } }).eq("id", id).eq("updated_at", r.updated_at);
  } catch { /* the edition is made; only the suggestion comes back */ }
}

const lists = () => answer({
  ok: true,
  charterTypes: CHARTER_TYPES.map(([key, label]) => ({ key, label, terms: suggestedTerms(key) })),
  headlines: TIERS,
  priceModes: [["breakdown", "Breakdown"], ["plus_extras", "Plus extras"], ["all_inclusive", "All-inclusive"], ["day_charter", "Day charter"]].map(([key, label]) => ({ key, label })),
  limits: { note: NOTE_MAX, coverLine: COVER_LINE_MAX, week: { ...WEEK_LIMITS }, photos: 24 },
  snippets: SNIPPET_CATEGORIES.map(({ key, label }) => ({
    key, label, items: DEFAULT_SNIPPETS.filter((s) => s.category === key).map((s) => ({ id: s.id, label: s.label, body: s.body })),
  })),
  stages: [["new", "New"], ["drafted", "Drafted"], ["sent", "Sent"], ["in_conversation", "In conversation"], ["negotiating", "Negotiating"], ["won", "Won"], ["lost", "Lost"]]
    .map(([key, label]) => ({ key, label })),
  lost: [...LOST].map(([key, label]) => ({ key, label })),
});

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
  if (asked.move === "lists") return lists();
  const id = String(asked.ref ?? "");
  if (!UUID.test(id)) return bad();

  try {
    const r = await getRequestLight(id);
    return r ? await act(id, r as Light, asked) : gone();
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
