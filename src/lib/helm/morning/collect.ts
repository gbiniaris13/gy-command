// src/lib/helm/morning/collect.ts
// Gathers the facts for the Morning Helm. Reads the Helm, Gmail (by address,
// the follow-up engine's own reader) and the WhatsApp/iMessage copy. Sends
// nothing and changes no request.

import { createServiceClient } from "@/lib/supabase-server";
import { getSetting, gmailFetch } from "@/lib/google-api";
import { helmDisplayName } from "@/lib/helm/addressing";
import { refCode } from "@/lib/helm/refcode";
import { cleanYachtInMind } from "@/lib/helm/yacht-in-mind";
import { readPipeline } from "@/lib/helm/pipeline";
import { readBooking } from "@/lib/helm/booking";
import { readFollowupSettings } from "../followup/settings";
import { clientTimezone } from "../followup/calendar";
import { readGmailByAddress, helmItems, type HelmMsg, type TimelineItem } from "../followup/context";
import { athensDay, isAutoOutbound, isCallNote, EMPTY_READ, type Facts, type SupplierFact, type WonFact, type Read } from "./rules";
import { readConversation } from "./read";
import { loadReads, saveReads, loadViews, saveViews, loadPrepared, READ_VERSION, type ReadCache, type ViewSnaps } from "./state";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const COLS = "id,status,request_type,client_title,client_name,client_surname,client_email,client_whatsapp,budget,party_size,dates_from,dates_to,created_at,last_activity_at,follow_up_at,proposal_generated_at,salon:extraction->salon,supplier_threads:extraction->supplier_threads,followup:extraction->followup,pipeline:extraction->pipeline,booking:extraction->booking,yacht_in_mind:extraction->yacht_in_mind";

type Row = {
  id: string; status: string; request_type: string | null; client_title: string | null; client_name: string | null; client_surname: string | null;
  client_email: string | null; client_whatsapp: string | null; budget: string | null; party_size: string | number | null; dates_from: string | null; dates_to: string | null;
  created_at: string; last_activity_at: string | null; follow_up_at: string | null; proposal_generated_at: string | null;
  salon: { views?: number; first_at?: string; last_at?: string; hold?: { yacht: string; at: string } } | null;
  supplier_threads: { email: string; thread_id: string; at: string }[] | null;
  followup: Record<string, unknown> | null; pipeline: unknown; booking: unknown; yacht_in_mind: unknown;
};

export type Collected = {
  facts: Facts[]; won: WonFact[];
  notes: { whatsappAt: string | null; whatsappFresh: boolean; blind: string[]; supplierErrors: number };
};

/** George's own test cards. */
export function isTestRow(r: { client_name?: string | null; client_surname?: string | null; client_email?: string | null }): boolean {
  return /@georgeyachts\.com$/i.test(r.client_email ?? "") || /biniaris/i.test(`${r.client_surname ?? ""} ${r.client_name ?? ""}`) || /\btest\b/i.test(`${r.client_name ?? ""} ${r.client_surname ?? ""}`);
}

async function pool<T, R>(list: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length || 1) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
  }));
  return out;
}

const maxIso = (...xs: (string | null | undefined)[]) => {
  const t = xs.filter((x): x is string => !!x && !Number.isNaN(Date.parse(x))).map((x) => Date.parse(x));
  return t.length ? new Date(Math.max(...t)).toISOString() : null;
};

async function gmail(r: Row, extra: string[], light = true): Promise<{ items: TimelineItem[]; ok: boolean }> {
  if (!r.client_email && !extra.length) return { items: [], ok: true };
  const since = new Date(Date.parse(r.created_at) - 10 * DAY).toISOString();
  for (let k = 0; k < 2; k++) {
    try {
      const g = await readGmailByAddress([r.client_email ?? "", ...extra], since, 25, { light, fullLast: 8 });
      if (g.ok) return { items: g.items, ok: true };
    } catch { /* once more */ }
    await new Promise((s) => setTimeout(s, 1500));
  }
  return { items: [], ok: false };
}

/** Opens before this feature kept its own count: the "is reading the proposal"
 *  notices carry the running total, at most one every six hours. */
async function viewsFromNotices(name: string, nowMs: number): Promise<number | null> {
  try {
    const q = encodeURIComponent(`"is reading the proposal" "${name}" newer_than:12d`);
    const l = await gmailFetch(`/messages?q=${q}&maxResults=15`);
    if (!l.ok) return null;
    const ids = ((await l.json()).messages ?? []) as { id: string }[];
    const seen: { t: number; v: number }[] = [];
    for (const { id } of ids) {
      const m = await gmailFetch(`/messages/${id}?format=full`);
      if (!m.ok) continue;
      const j = (await m.json()) as { internalDate?: string; snippet?: string; payload?: unknown };
      const raw = JSON.stringify(j.payload ?? {}).match(/"data":"([^"]+)"/g) ?? [];
      const text = raw.map((x) => { try { return Buffer.from(x.slice(8, -1).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return ""; } }).join("\n");
      const v = text.match(/Views:\s*(\d+)/);
      if (v) seen.push({ t: Number(j.internalDate), v: Number(v[1]) });
    }
    if (!seen.length) return null;
    const cut = nowMs - 72 * HOUR;
    const before = seen.filter((s) => s.t <= cut).sort((a, b) => b.t - a.t)[0];
    if (before) return before.v;
    const first = seen.sort((a, b) => a.t - b.t)[0];
    return first.v - 1; // the notice itself was one open
  } catch { return null; }
}

export async function collect(opts: { now?: number; save?: boolean; ai?: boolean; suppliers?: boolean } = {}): Promise<Collected> {
  const now = opts.now ?? Date.now();
  const today = athensDay(now);
  const db = createServiceClient();
  const { data, error } = await db.from("helm_requests").select(COLS).in("status", ["new", "drafted", "sent", "in_conversation", "negotiating", "won"]).order("created_at", { ascending: false }).limit(400);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as Row[]).filter((r) => !isTestRow(r));
  const open = rows.filter((r) => r.status !== "won");
  const name = (r: Row) => helmDisplayName(r);

  // Messages kept in the Helm (WhatsApp, iMessage, notes), all cards at once.
  const msgs = new Map<string, HelmMsg[]>();
  const ids = open.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 20) {
    const { data: m, error: e } = await db.from("helm_messages").select("request_id,direction,channel,body,created_at").in("request_id", ids.slice(i, i + 20)).order("created_at", { ascending: true }).limit(5000);
    if (e) throw new Error(e.message);
    for (const x of (m ?? []) as (HelmMsg & { request_id: string })[]) msgs.set(x.request_id, [...(msgs.get(x.request_id) ?? []), x]);
  }

  let whatsappAt: string | null = null;
  try { whatsappAt = (JSON.parse((await getSetting("conversation_sync_last")) || "{}") as { at?: string }).at ?? null; } catch { /* unknown */ }

  const cache: ReadCache = await loadReads();
  const snaps: ViewSnaps = await loadViews();
  const nextCache: ReadCache = {};
  const blind: string[] = [];

  const facts = await pool(open, 3, async (r): Promise<Facts> => {
    const extraction = { followup: r.followup ?? {}, pipeline: r.pipeline ?? {} };
    const set = readFollowupSettings(extraction);
    const pipe = readPipeline(extraction);
    const fu = pipe.fu ?? [];
    const { tz, source } = clientTimezone(set.tz, r.client_whatsapp);
    const gm = await gmail(r, set.extra_emails ?? []);
    if (!gm.ok) blind.push(name(r));
    const own = helmItems(msgs.get(r.id) ?? []);
    const items = [...gm.items, ...own].sort((a, b) => a.ts.localeCompare(b.ts));
    const conv = items.filter((i) => i.direction !== "note" && !(i.direction === "out" && i.channel === "email" && isAutoOutbound(i.subject)));
    const lastInItem = [...conv].reverse().find((i) => i.direction === "in") ?? null;
    const ticked = fu.filter((s) => s.done_at);
    const callNotes = own.filter((i) => i.direction === "note" && isCallNote(i.text)).map((i) => i.ts);
    const lastCall = maxIso(...callNotes, ...ticked.filter((s) => s.how === "call").map((s) => s.done_at));
    const personalOut = [...conv].reverse().find((i) => i.direction === "out")?.ts ?? null;
    const lastOut = maxIso(personalOut, lastCall, ...ticked.map((s) => s.done_at));
    const newest = maxIso(items.at(-1)?.ts, lastCall) ?? "";

    let read: Read = EMPTY_READ;
    const c = cache[r.id];
    if (gm.ok && newest && now - Date.parse(newest) < 45 * DAY && conv.length) {
      if (c && c.ts === newest && c.v === READ_VERSION) { read = c.read; nextCache[r.id] = c; }
      else if (opts.ai !== false) {
        const got = await readConversation(items.filter((i) => i.direction === "note" || conv.includes(i)), today);
        if (got) { read = got; nextCache[r.id] = { ts: newest, v: READ_VERSION, read: got }; }
        else if (c) nextCache[r.id] = c;
      }
      // The hourly re-plan already judged this very message: its answer stands
      // when the reader had nothing to say.
      if (read.needsReply === null && lastInItem && r.followup?.last_in_ts === lastInItem.ts && typeof r.followup?.last_in_needs_reply === "boolean") read = { ...read, needsReply: r.followup.last_in_needs_reply as boolean };
    }

    const views = r.salon?.views ?? 0;
    let last72: number | null = null;
    if (views && r.salon?.last_at && now - Date.parse(r.salon.last_at) < 72 * HOUR) {
      if (r.salon.first_at && now - Date.parse(r.salon.first_at) <= 72 * HOUR) last72 = views;
      else {
        const old = (snaps[r.id] ?? []).filter((s) => now - Date.parse(s.t) >= 72 * HOUR).at(-1);
        const base = old ? old.v : await viewsFromNotices(r.client_surname || name(r), now);
        last72 = base === null ? null : Math.max(0, views - base);
      }
    } else if (views) last72 = 0;

    const undone = fu.filter((s) => !s.done_at).sort((a, b) => a.due.localeCompare(b.due));
    const prepared = await loadPrepared(r.id);
    return {
      id: r.id, status: r.status, ref: refCode(r.created_at), client: name(r), isAgent: r.request_type === "travel_agent", email: r.client_email, phone: r.client_whatsapp,
      tz, tzGuess: source === "default", createdAt: r.created_at, budget: r.budget, guests: r.party_size === null ? null : String(r.party_size), datesFrom: r.dates_from,
      blind: !gm.ok, lastIn: lastInItem?.ts ?? null, lastInChannel: lastInItem?.channel ?? null, lastOut,
      everOut: !!lastOut || !!pipe.sent_at || ["sent", "in_conversation", "negotiating"].includes(r.status), read, lastCall,
      followUpAt: r.follow_up_at, step: undone[0] ? { touch: undone[0].touch, kind: undone[0].kind, how: undone[0].how } : null,
      sentAt: pipe.sent_at ?? null, hasPlan: !!undone.length || !!r.follow_up_at, clientDate: set.client_followup_date ?? null,
      views, viewsLast72h: last72, lastView: r.salon?.last_at ?? null, hold: r.salon?.hold ?? null,
      optionExpires: set.option_expires_at ?? null, earlyBooking: set.early_booking_deadline ?? null,
      lastActivity: maxIso(newest || null, r.last_activity_at, r.salon?.last_at),
      planNext: undone[0]?.due ?? (r.follow_up_at ? r.follow_up_at.slice(0, 10) : null),
      contractDocs: readBooking(r.booking).documents.filter((d) => d.type === "contract").map((d) => d.name),
      yachtInMind: cleanYachtInMind(r.yacht_in_mind) || null,
      proposalSent: !!pipe.sent_at || ["sent", "negotiating"].includes(r.status) || (r.status === "in_conversation" && !!r.proposal_generated_at),
      suppliers: [], draftReady: !!prepared && prepared.newest === newest, newest,
    };
  });

  let supplierErrors = 0;
  if (opts.suppliers !== false) supplierErrors = await addSuppliers(open, facts, now);

  if (opts.save) {
    await saveReads(nextCache);
    const keep: ViewSnaps = {};
    for (const r of open) if (r.salon?.views) keep[r.id] = [...(snaps[r.id] ?? []).filter((s) => now - Date.parse(s.t) < 6 * DAY), { t: new Date(now).toISOString(), v: r.salon.views }];
    await saveViews(keep);
  }

  const won: WonFact[] = [];
  for (const r of rows.filter((x) => x.status === "won")) {
    const b = readBooking(r.booking);
    let from = r.dates_from, to = r.dates_to;
    if (b.cabin_id) {
      const { data: cab } = await db.from("cabins").select("charter_period_from, charter_period_to").eq("id", b.cabin_id).maybeSingle();
      from = cab?.charter_period_from ?? from; to = cab?.charter_period_to ?? to;
    }
    won.push({ id: r.id, client: name(r), ref: refCode(r.created_at), vessel: b.vessel, from: from?.slice(0, 10) ?? null, to: to?.slice(0, 10) ?? null, payment: b.payment_status, notes: b.payment_notes ?? "", docs: b.documents.map((d) => ({ type: d.type, name: d.name })), whiteLabel: b.white_label, isAgent: r.request_type === "travel_agent" });
  }
  return { facts, won, notes: { whatsappAt, whatsappFresh: !!whatsappAt && now - Date.parse(whatsappAt) < 3 * HOUR, blind, supplierErrors } };
}

type Hdr = { id: string; labelIds?: string[]; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } };
const hdr = (m: Hdr, n: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";

/** Same matching as the card's supplier panel: the bound threads plus any new
 *  email quoting the Ref code. Only cards whose inquiry is recent. */
async function addSuppliers(rows: Row[], facts: Facts[], now: number): Promise<number> {
  let errors = 0;
  const live = rows.filter((r) => (r.supplier_threads ?? []).some((t) => now - Date.parse(t.at) < 14 * DAY));
  if (!live.length) return 0;
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("id,supplier_raw").in("id", live.map((r) => r.id));
  const raw = new Map(((data ?? []) as { id: string; supplier_raw: string | null }[]).map((x) => [x.id, x.supplier_raw ?? ""]));
  await pool(live, 2, async (r) => {
    const f = facts.find((x) => x.id === r.id)!;
    // Replies older than the proposal already shaped it, imported or pasted.
    const floor = Math.max(now - 14 * DAY, Date.parse(f.sentAt ?? "") || 0, Date.parse(r.proposal_generated_at ?? "") || 0);
    const done = (id: string) => (raw.get(r.id) ?? "").includes(`[gmail:${id}]`);
    const seen = new Set<string>();
    const out: SupplierFact[] = [];
    for (const t of (r.supplier_threads ?? []).filter((x) => now - Date.parse(x.at) < 14 * DAY)) {
      const res = await gmailFetch(`/threads/${t.thread_id}?format=metadata&metadataHeaders=From`).catch(() => null);
      if (!res?.ok) { errors++; continue; }
      const inbound = (((await res.json()) as { messages?: Hdr[] }).messages ?? []).filter((m) => !m.labelIds?.includes("SENT") && !m.labelIds?.includes("DRAFT"));
      inbound.forEach((m) => seen.add(m.id));
      out.push({ email: t.email, at: t.at, replied: inbound.length > 0, pending: inbound.filter((m) => !done(m.id) && Number(m.internalDate) > floor).map((m) => ({ id: m.id, at: new Date(Number(m.internalDate)).toISOString() })) });
    }
    const code = refCode(r.created_at);
    const res = code ? await gmailFetch(`/messages?q=${encodeURIComponent(`"${code}" in:inbox newer_than:14d`)}&maxResults=15`).catch(() => null) : null;
    if (res?.ok) {
      const client = [r.client_email ?? "", ...(((r.followup?.extra_emails as string[] | undefined) ?? []))].map((x) => x.toLowerCase()).filter(Boolean);
      for (const s of ((await res.json()) as { messages?: { id: string }[] }).messages ?? []) {
        if (seen.has(s.id)) continue;
        const m = await gmailFetch(`/messages/${s.id}?format=metadata&metadataHeaders=From`).catch(() => null);
        if (!m?.ok) continue;
        const j = (await m.json()) as Hdr;
        const from = hdr(j, "from").toLowerCase();
        if (j.labelIds?.includes("SENT") || /georgeyachts\.com/.test(from) || client.some((c) => from.includes(c))) continue;
        const mail = from.match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ?? from;
        const pend = !done(j.id) && Number(j.internalDate) > floor ? [{ id: j.id, at: new Date(Number(j.internalDate)).toISOString() }] : [];
        const known = out.find((x) => x.email.split("@")[1] === mail.split("@")[1]);
        if (known) { known.replied = true; known.pending.push(...pend); }
        else if (pend.length) out.push({ email: mail, at: pend[0].at, replied: true, pending: pend });
      }
    }
    f.suppliers = out;
  });
  return errors;
}
