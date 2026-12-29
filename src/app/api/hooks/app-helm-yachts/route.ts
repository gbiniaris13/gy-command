// /api/hooks/app-helm-yachts
//
// How the yachts of a request come in, from George's own app, the Command
// Center (2026-12-29): the suppliers' answers, the import from Gmail, the
// picker, the supplier's text, the inquiry to the suppliers, photos and
// brochures.
//
//   POST { ref, move, … }. The moves:
//     read       where the request stands: its cards, photos, brochure
//     replies    the suppliers' answers that belong to this request
//     inbox, thread   emails to choose from. Nothing is kept
//     import     the emails he ticked go into the supplier's text
//     scan       the names of the yachts in an email. Nothing is kept
//     add        the yachts he ticked or typed become cards
//     source, saveSource   the supplier's text
//     suppliers  his list, with who was already asked
//     saveSupplier, nameSupplier, dropSupplier   that list changes
//     inquiry    the letter to the suppliers is written. NOTHING is sent
//     send       it leaves, one separate email to each, after his yes
//     addLink, dropMedia   a photo or brochure, by its address
//     brochureAddress, brochureDone   a PDF goes straight to the storage
//     videoAddress   the same for his video
//
//   POST ?ref&slot&file… with an image as the body: one photo.
//
// Every one of them runs the same code as the Helm's own page. A "no" that has
// a reason answers 200 with { ok: false, why }, so that the app can say it.

import { createHash } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { answer, line, moment, refusal } from "@/lib/app-door";
import { getSetting, setSetting } from "@/lib/google-api";
import { getMessages, getRequestLight, updateRequest } from "@/lib/helm-admin";
import { agencyAlreadySent } from "@/lib/helm/agency";
import { actAgencyInquiry, scrubClient } from "@/lib/helm/agency-inquiry-act";
import { actExtractPicked, actScanYachts } from "@/lib/helm/extract-act";
import { actGmailImport } from "@/lib/helm/gmail-import-act";
import { actBrochureUploadUrl, actMediaAction, actMediaFile, actVideoUploadSign } from "@/lib/helm/media-act";
import { resolveAgencyRecipients } from "@/lib/helm/recipients";
import { refCode } from "@/lib/helm/refcode";
import {
  addToSupplierBook, getSupplierBook, isValidSupplierEmail, removeFromSupplierBook, setSupplierFields, type SupplierEntry,
} from "@/lib/helm/supplier-book";
import { actSupplierReplies } from "@/lib/helm/supplier-replies-act";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // a whole fleet with its brochures, as on the Helm's page

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GMAIL_ID = /^[\w-]{1,64}$/;
const HIM = "George, from the app"; // the history says who imported, and from where
const MAX_BODY = 2_000_000;
const MAX_PHOTO = 4_300_000; // the platform refuses 4.5 MB
const MAX_BROCHURE = 45 * 1024 * 1024;
const MAX_VIDEO = 98 * 1024 * 1024;
const MAX = { source: 1_500_000, letter: 12_000, subject: 300, link: 4000, emails: 10, names: 60, name: 120, to: 40, more: 24 };
const TWICE_MS = 10 * 60_000;
const BUSY_MS = 5 * 60_000;
const STOP_MS = 240_000;
const BUSY = "helm_inquiry_sending";
const PERIODS = new Map([["1d", "today"], ["3d", "the last 3 days"], ["7d", "the last 7 days"], ["30d", "the last 30 days"]]);
const SLOTS = new Set(["photo", "more", "brochure"]);

type Asked = Record<string, unknown>;
type Light = NonNullable<Awaited<ReturnType<typeof getRequestLight>>>;
type Said = { ok?: boolean; error?: string } & Record<string, unknown>;
type Media = { main_url?: unknown; brochure_url?: unknown; extra_urls?: unknown };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** What the page's code says about it, as one plain line. */
const plain = (v: unknown, max: number) => line(typeof v === "string" ? v.replace(/\s*\u2014\s*/g, ", ") : v, max);
const no = (why: string, detail?: unknown) => answer({ ok: false, why, detail: plain(detail, 400) });
const bad = () => answer({ error: "bad_request" }, 400);
const missing = () => answer({ error: "not_found" }, 404);
const some = (v: unknown): v is string => typeof v === "string" && !!v.trim();

/** A short mark of something he saw. If it differs now, it changed meanwhile. */
const markOf = (v: string) => (v ? createHash("sha256").update(v).digest("hex").slice(0, 16) : "");

/** Runs what the Helm's page runs, and reads its answer. */
async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Said }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Said };
}

// ── What the app reads ─────────────────────────────────────────────────────

const picture = (v: unknown) => (some(v) ? { url: v, mark: markOf(v) } : null);

function cardsOf(r: Light) {
  const ex = (r.extraction && typeof r.extraction === "object" ? r.extraction : {}) as { yachts?: unknown };
  const media = (r.combined_media && typeof r.combined_media === "object" ? r.combined_media : {}) as Record<string, Media | undefined>;
  return (Array.isArray(ex.yachts) ? ex.yachts : []).map((y, index) => {
    const name = line((y as { vessel_name?: { value?: unknown } } | null)?.vessel_name?.value, 120);
    const m = media[String(index)] ?? {};
    return {
      index,
      name,
      mark: markOf(`${index} ${name ?? ""}`),
      photo: picture(m.main_url),
      more: (Array.isArray(m.extra_urls) ? m.extra_urls : []).flatMap((u) => picture(u) ?? []),
      brochure: picture(m.brochure_url),
    };
  });
}

const sourceOf = (r: Light) => String(r.supplier_raw ?? "");

function stateOf(r: Light) {
  const source = sourceOf(r);
  const photos = (Array.isArray(r.vessel_photos) ? r.vessel_photos : []) as { url?: unknown; source?: unknown }[];
  return {
    code: refCode(r.created_at) || null,
    mode: r.mode === "combined" || r.mode === "single" ? r.mode : null,
    thread: !!r.gmail_thread_id,
    source: { length: source.length, mark: markOf(source) },
    cards: cardsOf(r),
    photos: photos.flatMap((p) => { const x = picture(p?.url); return x ? [{ ...x, link: p.source === "link" }] : []; }),
    brochure: picture(r.brochure_url),
  };
}

/** The request as it now stands. */
async function whole(id: string, more: Record<string, unknown> = {}) {
  const r = await getRequestLight(id);
  return r ? answer({ ok: true, state: stateOf(r as Light), ...more }) : missing();
}

/** An email as his page lists it: who, when in Athens, about what. */
function emailOf(m: { id: string; from: string; subject?: string; date: string; snippet: string }) {
  const at = moment(m.date);
  const who = m.from.match(/^\s*"?([^"<]+?)"?\s*</);
  return {
    id: m.id,
    from: line(who ? who[1] : m.from, 200) ?? "",
    subject: line(m.subject, 300),
    at,
    when: at
      ? new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Athens" })
      : line(m.date, 80) ?? "",
    snippet: line(m.snippet, 500) ?? "",
  };
}

type Listed = Parameters<typeof emailOf>[0];

async function listed(id: string, body: Record<string, unknown>, words: string) {
  const { status, said } = await ran(actGmailImport(id, body, HIM));
  if (status !== 200) return no("try_again", said.error);
  return answer({ ok: true, words, emails: ((said.messages ?? []) as Listed[]).map(emailOf) });
}

// ── His suppliers ──────────────────────────────────────────────────────────

/** Everyone who has this request's inquiry: the history, and the threads it opened. */
async function askedOf(id: string, r: Light): Promise<Set<string>> {
  const threads = (r.extraction as { supplier_threads?: unknown } | null)?.supplier_threads;
  return new Set([
    ...agencyAlreadySent(await getMessages(id)),
    ...(Array.isArray(threads) ? threads : []).map((t) => text((t as { email?: unknown } | null)?.email).toLowerCase()).filter(Boolean),
  ]);
}

/** The saved list and this request's own addresses, as one list. */
async function suppliers(id: string, r: Light, book?: SupplierEntry[]) {
  let saved = book;
  // The list may be out of reach: the request's own addresses still work.
  if (!saved) try { saved = await getSupplierBook(); } catch { /* said below */ }
  const known = new Set((saved ?? []).map((b) => b.email));
  const own = [...new Set(resolveAgencyRecipients(r.central_agency_email, r.supplier_raw, r.client_email).map((e) => e.toLowerCase()))];
  const contacted = await askedOf(id, r);
  const list = [...(saved ?? []), ...own.filter((e) => !known.has(e)).map((email) => ({ email, name: "", info: "" }))]
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email))
    .map((s) => ({
      email: s.email, name: s.name, info: s.info,
      saved: known.has(s.email),
      contacted: contacted.has(s.email),
      ticked: own.includes(s.email) && !contacted.has(s.email),
    }));
  return answer({ ok: true, loaded: !!saved, suppliers: list });
}

/** The same letter left for them a moment ago: the answer was lost, and he pressed again. */
async function justLeft(id: string, r: Light, to: string, letter: string): Promise<boolean> {
  const since = Date.now() - TWICE_MS;
  const same = scrubClient(letter, r as Parameters<typeof scrubClient>[1]);
  return (await getMessages(id)).some((m) =>
    Date.parse(m.created_at) > since && agencyAlreadySent([m]).includes(to) && (m.body ?? "").endsWith(`\n\n${same}`));
}

/**
 * One separate email to each. They go one by one through the page's own code,
 * so that each is in the history the moment it leaves: if the fourth fails,
 * nobody writes again to the first three.
 */
async function sendAll(id: string, subject: string, letter: string, to: string[], again: Set<string>) {
  const started = Date.now();
  const went = { sent: [] as string[], already: [] as string[], unsure: [] as string[], waiting: [] as string[] };
  let detail: string | null = null;
  for (const [n, one] of to.entries()) {
    if (Date.now() - started > STOP_MS) { went.waiting = to.slice(n); break; }
    const now = await getRequestLight(id) as Light | null;
    if (!now) { went.waiting = to.slice(n); break; }
    const had = (await askedOf(id, now)).has(one);
    if (had && (!again.has(one) || await justLeft(id, now, one, letter))) { went.already.push(one); continue; }
    const { status, said } = await ran(actAgencyInquiry(id, { action: "send", subject, body: letter, to: [one] }));
    if (status === 200 && said.sent === 1) { went.sent.push(one); continue; }
    detail = plain(said.error, 400);
    // Gmail refused it: it did not leave, and the rest would be refused too.
    if (/^gmail send 4\d\d/.test(said.error ?? "")) { went.waiting = to.slice(n); break; }
    // It may have left, and only its record failed. Its thread, when there is one, tells.
    const after = await getRequestLight(id).catch(() => null) as Light | null;
    if (!had && after && (await askedOf(id, after).catch(() => new Set<string>())).has(one)) { went.sent.push(one); continue; }
    went.unsure.push(one);
    went.waiting = to.slice(n + 1);
    break;
  }
  return { ...went, detail };
}

// ── Photos and brochures ───────────────────────────────────────────────────

type Place = { slot: string; yacht: number | null; now: { url: string; mark: string } | null; more: { url: string; mark: string }[] };

/** Where it goes: a card of this request, or the request itself when it has one yacht. */
function placeOf(r: Light, asked: { slot: unknown; yacht: unknown; card: unknown }): Place | "bad" | "changed" {
  const slot = text(asked.slot);
  if (!SLOTS.has(slot)) return "bad";
  const s = stateOf(r);
  if (asked.yacht === null || asked.yacht === undefined || asked.yacht === "") {
    if (slot === "more") return "bad";
    if (s.mode === "combined") return "changed";
    return { slot, yacht: null, now: slot === "brochure" ? s.brochure : null, more: s.photos };
  }
  const yacht = Number(asked.yacht);
  if (!Number.isInteger(yacht) || yacht < 0) return "bad";
  const card = s.cards[yacht];
  // A yacht was taken off meanwhile, and the ones after it moved up by one.
  if (s.mode !== "combined" || !card || card.mark !== asked.card) return "changed";
  return { slot, yacht, now: slot === "photo" ? card.photo : slot === "brochure" ? card.brochure : null, more: card.more };
}

/** A photo of the request, or one more on a card, joins the others. The rest replaces what is there. */
const joins = (p: Place) => p.slot === "more" || (p.slot === "photo" && p.yacht === null);

async function photoIn(req: NextRequest): Promise<NextResponse> {
  const q = req.nextUrl.searchParams;
  const type = text(req.headers.get("content-type")).split(";")[0].toLowerCase().replace(/^image\/jpg$/, "image/jpeg");
  const file = text(q.get("file")).toLowerCase();
  if (!UUID.test(q.get("ref") ?? "") || !UUID.test(file)) return bad();
  if (Number(req.headers.get("content-length") ?? 0) > MAX_PHOTO) return no("too_big");
  const bytes = Buffer.from(await req.arrayBuffer());
  if (!bytes.length) return bad();
  if (bytes.length > MAX_PHOTO) return no("too_big");
  const real = bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg"
    : bytes.subarray(0, 4).toString("hex") === "89504e47" ? "image/png"
    : bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : null;
  if (!real || real !== type) return no("not_a_photo");

  const r = await getRequestLight(q.get("ref")!) as Light | null;
  if (!r) return missing();
  const id = String(r.id);
  const p = placeOf(r, { slot: q.get("slot"), yacht: q.get("yacht"), card: q.get("card") });
  if (p === "bad" || (typeof p === "object" && p.slot === "brochure")) return bad();
  if (p === "changed") return no("changed");
  // Our storage keeps the name of the file: this very photo is already in.
  if ([p.now, ...p.more].some((x) => x?.url.toLowerCase().includes(`/${file}-`))) return whole(id);
  if (!joins(p) && (p.now?.mark ?? "") !== (q.get("was") ?? "")) return no("changed");
  if (p.slot === "more" && p.more.length >= MAX.more) return no("full");

  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], `${file}.${real.slice(6)}`, { type: real }));
  form.append("kind", p.slot === "more" ? "extra" : "photo");
  if (p.yacht !== null) form.append("yacht_index", String(p.yacht));
  const { status, said } = await ran(actMediaFile(id, form));
  return status === 200 ? whole(id) : no("try_again", said.error);
}

// ── What he does ───────────────────────────────────────────────────────────

async function act(id: string, r: Light, asked: Asked): Promise<NextResponse> {
  const email = text(asked.email).toLowerCase();
  switch (asked.move) {
    case "read":
      return answer({ ok: true, state: stateOf(r) });

    case "replies": {
      const { status, said } = await ran(actSupplierReplies(id));
      if (status !== 200) return no("try_again", said.error);
      const groups = (said.groups ?? []) as { supplier: string; replies: (Listed & { imported: boolean })[] }[];
      return answer({
        ok: true, code: text(said.code) || null, fresh: Number(said.newCount) || 0,
        groups: groups.map((g) => ({ supplier: g.supplier, replies: g.replies.map((m) => ({ ...emailOf(m), imported: m.imported })) })),
      });
    }

    // The question to Gmail is built here, exactly as the page builds it.
    case "inbox": {
      const period = asked.period === undefined ? "3d" : text(asked.period);
      const since = PERIODS.get(period);
      const from = line(asked.from, 200);
      if (!since) return bad();
      const parts = ["in:inbox", `newer_than:${period}`];
      const words: string[] = [];
      if (from) { parts.push(`from:(${from})`); words.push(`from "${from}"`); }
      if (asked.pdf === true) { parts.push("has:attachment filename:pdf"); words.push("with a PDF attached"); }
      words.push(`received ${since}`);
      return listed(id, { action: "search", q: parts.join(" ") }, `Inbox emails ${words.join(", ")}, newest first.`);
    }

    case "thread":
      return r.gmail_thread_id ? listed(id, { action: "thread" }, "All emails in this request's own conversation.") : no("no_thread");

    case "import": {
      const ids = Array.isArray(asked.emails) ? [...new Set(asked.emails.map(text))] : [];
      if (!ids.length || !ids.every((x) => GMAIL_ID.test(x))) return bad();
      if (ids.length > MAX.emails) return no("too_many");
      const { status, said } = await ran(actGmailImport(id, { action: "import", messageIds: ids, readBrochures: asked.brochures !== false }, HIM));
      if (status !== 200) return no("try_again", said.error);
      const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
      return whole(id, {
        report: {
          imported: Number(said.appended) || 0,
          refreshed: count(said.refreshed),
          skipped: count(said.skipped),
          brochures: ((said.brochures ?? []) as { filename: string; url: string; facts: boolean }[]).map((b) => ({ name: b.filename, url: b.url, facts: b.facts })),
          warnings: ((said.warnings ?? []) as string[]).flatMap((w) => plain(w, 400) ?? []),
        },
      });
    }

    case "scan":
    case "add": {
      const imported = asked.from === "imported";
      const pasted = text(asked.text);
      if (!imported && (asked.from !== "pasted" || !pasted || pasted.length > MAX.source)) return bad();
      if (imported && !sourceOf(r).trim()) return no("nothing_imported");
      const from = imported ? { useImported: true } : { text: pasted };
      if (asked.move === "scan") {
        const { status, said } = await ran(actScanYachts(id, from));
        if (status !== 200) return no(status === 400 ? "none_found" : "try_again", said.error);
        return answer({ ok: true, yachts: (said.yachts as { name: string; line: string }[]).map((y) => ({ name: y.name, line: y.line || null })) });
      }
      // Ticked from the list, or typed by him: one per line, or with commas.
      const names = [...new Set(some(asked.typed)
        ? asked.typed.split(/\r?\n|,|;/).map((n) => n.trim()).filter(Boolean)
        : Array.isArray(asked.names) ? asked.names.map(text).filter(Boolean) : [])];
      if (!names.length || names.some((n) => n.length > MAX.name)) return bad();
      if (names.length > MAX.names) return no("too_many");
      const { status, said } = await ran(actExtractPicked(id, { ...from, names }));
      if (status !== 200) return no(status !== 400 ? "try_again" : /already on/.test(said.error ?? "") ? "already_on" : "none_read", said.error);
      const lost = (said.reconciliation as { missing?: unknown } | null)?.missing;
      return whole(id, { added: ((said.names ?? []) as unknown[]).map(String), missing: Array.isArray(lost) ? lost.map(String) : [] });
    }

    case "source":
      return answer({ ok: true, text: sourceOf(r), mark: markOf(sourceOf(r)) });

    case "saveSource": {
      if (typeof asked.text !== "string" || asked.text.length > MAX.source || typeof asked.was !== "string") return bad();
      if (asked.text === sourceOf(r)) return whole(id);
      if (asked.was !== markOf(sourceOf(r))) return no("changed");
      await updateRequest(id, { supplier_raw: asked.text });
      return whole(id);
    }

    case "suppliers":
      return suppliers(id, r);

    case "saveSupplier":
      if (!isValidSupplierEmail(email)) return no("not_an_email");
      return suppliers(id, r, await addToSupplierBook([email]));

    case "nameSupplier": {
      const was = asked.was as { name?: unknown; info?: unknown } | null;
      if (typeof asked.name !== "string" || typeof asked.info !== "string" || !was || typeof was !== "object") return bad();
      const now = (await getSupplierBook()).find((s) => s.email === email);
      if (!now) return no("not_saved");
      const tidy = (v: string, max: number) => v.replace(/\s+/g, " ").trim().slice(0, max);
      const same = now.name === tidy(asked.name, 60) && now.info === tidy(asked.info, 400);
      if (!same && (now.name !== was.name || now.info !== was.info)) return no("changed");
      return suppliers(id, r, same ? undefined : await setSupplierFields(email, { name: asked.name, info: asked.info }));
    }

    case "dropSupplier":
      if (!isValidSupplierEmail(email)) return no("not_an_email");
      return suppliers(id, r, await removeFromSupplierBook(email));

    case "inquiry": {
      const { status, said } = await ran(actAgencyInquiry(id, { action: "generate" }));
      return status === 200 ? answer({ ok: true, subject: text(said.subject), body: text(said.body) }) : no("try_again", said.error);
    }

    case "send": {
      const subject = text(asked.subject).replace(/\s+/g, " ");
      const letter = text(asked.body);
      const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => text(x).toLowerCase()))] : []);
      const to = list(asked.to);
      if (!subject || subject.length > MAX.subject || !letter || letter.length > MAX.letter) return bad();
      // Never an empty list: the page's code would then choose the addresses by itself.
      if (!to.length || to.length > MAX.to || !to.every(isValidSupplierEmail)) return bad();
      if (to.includes(text(r.client_email).toLowerCase())) return no("client");
      let busy: { at?: number } = {};
      try { busy = JSON.parse((await getSetting(BUSY)) || "{}"); } catch { /* nobody is sending */ }
      if (Date.now() - (Number(busy?.at) || 0) < BUSY_MS) return no("busy");
      await setSetting(BUSY, JSON.stringify({ at: Date.now() }));
      try {
        return answer({ ok: true, ...(await sendAll(id, subject, letter, to, new Set(list(asked.again)))) });
      } finally {
        try { await setSetting(BUSY, "{}"); } catch { /* it lapses by itself */ }
      }
    }

    case "addLink": {
      const url = text(asked.url);
      if (!url || url.length > MAX.link) return bad();
      if (!/^https?:\/\/[^\s/]+/i.test(url)) return no("not_a_link");
      const p = placeOf(r, { slot: asked.slot, yacht: asked.yacht, card: asked.card });
      if (p === "bad") return bad();
      if (p === "changed") return no("changed");
      if ((joins(p) ? p.more : [p.now]).some((x) => x?.url === url)) return whole(id, { warning: null });
      if (!joins(p) && (p.now?.mark ?? "") !== text(asked.was)) return no("changed");
      if (p.slot === "more" && p.more.length >= MAX.more) return no("full");
      const { status, said } = await ran(actMediaAction(id, p.yacht === null
        ? { action: p.slot === "brochure" ? "add-brochure-link" : "add-photo-link", url }
        : p.slot === "more" ? { action: "add-combined-extra", index: p.yacht, url }
        : { action: "set-combined-link", index: p.yacht, field: p.slot === "brochure" ? "brochure_url" : "main_url", url }));
      return status === 200 ? whole(id, { warning: text(said.warning) || text(said.note) || null }) : no("try_again", said.error);
    }

    case "dropMedia": {
      const mark = text(asked.was);
      const p = placeOf(r, { slot: asked.slot, yacht: asked.yacht, card: asked.card });
      if (p === "bad" || !mark) return bad();
      if (p === "changed") return no("changed");
      const it = (joins(p) ? p.more : [p.now]).find((x) => x?.mark === mark);
      // Already gone, or another one stands in its place.
      if (!it) return joins(p) || !p.now ? whole(id) : no("changed");
      const { status, said } = await ran(actMediaAction(id, p.yacht === null
        ? p.slot === "brochure" ? { action: "remove-brochure" } : { action: "remove-photo", url: it.url }
        : p.slot === "more" ? { action: "remove-combined-extra", index: p.yacht, url: it.url }
        : { action: "remove-combined", index: p.yacht, field: p.slot === "brochure" ? "brochure_url" : "main_url" }));
      return status === 200 ? whole(id) : no("try_again", said.error);
    }

    case "brochureAddress": {
      const size = Number(asked.size);
      const name = line(asked.name, 200);
      if (!name || !Number.isFinite(size) || size <= 0) return bad();
      if (size > MAX_BROCHURE) return no("too_big");
      const { status, said } = await ran(actBrochureUploadUrl(id, { filename: name }));
      if (status !== 200) return no("try_again", said.error);
      const at = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/upload/sign/${said.bucket}/${said.path}`;
      return answer({
        ok: true, path: said.path, url: `${at}?token=${encodeURIComponent(String(said.token))}`, method: "PUT",
        headers: { "content-type": "application/pdf", "cache-control": "max-age=3600", "x-upsert": "false", apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "" },
      });
    }

    case "brochureDone": {
      const path = text(asked.path);
      const home = `brochures/${id}/`;
      if (!path.startsWith(home) || !/^[\w.-]+\.pdf$/.test(path.slice(home.length))) return bad();
      const p = placeOf(r, { slot: "brochure", yacht: asked.yacht, card: asked.card });
      if (p === "bad") return bad();
      if (p === "changed") return no("changed");
      if (p.now?.url.includes(`/${path}?`)) return whole(id);
      if ((p.now?.mark ?? "") !== text(asked.was)) return no("changed");
      const { status, said } = await ran(actMediaAction(id, { action: "finalize-brochure", path, ...(p.yacht === null ? {} : { yacht_index: p.yacht }) }));
      if (status !== 200) return no(/not.?found/i.test(said.error ?? "") ? "not_there" : "try_again", said.error);
      return whole(id);
    }

    case "videoAddress": {
      const size = Number(asked.size);
      if (!Number.isFinite(size) || size <= 0) return bad();
      if (size > MAX_VIDEO) return no("too_big");
      const { status, said } = await ran(actVideoUploadSign(id));
      if (status !== 200) return no(status === 400 ? "no_video" : "try_again", said.error);
      return answer({
        ok: true, url: `https://api.cloudinary.com/v1_1/${said.cloudName}/video/upload`,
        fields: { api_key: String(said.apiKey), timestamp: String(said.timestamp), signature: String(said.signature), folder: String(said.folder) },
      });
    }

    default:
      return bad();
  }
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  if (/^image\//i.test(req.headers.get("content-type") ?? "")) {
    try {
      return await photoIn(req);
    } catch {
      return answer({ error: "try_again" }, 502);
    }
  }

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
    if (!r) return missing();
    return await act(String(r.id), r as Light, asked);
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
