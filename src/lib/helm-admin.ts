// src/lib/helm-admin.ts
// =============================================================
// Admin-side data layer for The Helm — the charter REQUEST
// pipeline (the sale, before the voyage). Mirrors the shape of
// cabin-admin.ts: service-role reads/writes, throw on error.
//
// The Helm runs a request from first enquiry → drafted proposal →
// sent → conversation → Won/Lost. On Won, George hands off to The
// Cabin manually (out of scope here).
// =============================================================

import { createServiceClient } from "./supabase-server";
import { readBooking } from "./helm/booking";

// ─── Patience with the database ──────────────────────────────────────────────
// 2026-09-14, George: "One moment - the desk could not load" on every other
// open of a request, two days running, while he was writing an offer. The
// runtime log names it: "Failed to get API key info", the Supabase API
// gateway failing to look the key up (its status page: "API Gateway -
// Degraded Performance"). A read that fails for half a second does not need
// an error page; it needs a second try. Every read the Helm pages make on
// load, and the idempotent updates behind Save draft, now retry up to three
// times with a short pause. Inserts are NOT retried (a retry could double a
// message). Genuine errors (a bad column, a missing row) are thrown at once.
const TRANSIENT_DB = /API key info|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network|timeout|timed out|\b(50[0234]|52[0-4])\b|Bad Gateway|Gateway Time-?out|Service Unavailable|upstream|too many connections|connection (reset|closed|terminated)/i;
const RETRY_WAITS_MS = [400, 1200, 2500];
async function patiently<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      if (attempt >= RETRY_WAITS_MS.length || !TRANSIENT_DB.test(msg)) throw e;
      console.warn(`[helm-admin] ${label}: transient database error, retry ${attempt + 1}/${RETRY_WAITS_MS.length}: ${msg}`);
      await new Promise((r) => setTimeout(r, RETRY_WAITS_MS[attempt]));
    }
  }
}

import {
  yachtLabel,
  suggestFollowUps,
  nextDueTimestamp,
  readPipeline,
  type HelmPipeline,
} from "./helm/pipeline";
import { upsertContactByEmail, splitName } from "./contacts";
import { detectAiSource, readAiSource } from "@/lib/helm/ai-source";

import { readFollowupSettings } from "@/lib/helm/followup/settings";
import { cleanYachtInMind, readYachtInMind } from "@/lib/helm/yacht-in-mind";

export type HelmListItem = {
  id: string;
  status: string;
  client_name: string | null;
  client_email: string | null;
  occasion: string | null;
  dates_from: string | null;
  dates_to: string | null;
  area: string | null;
  follow_up_at: string | null;
  last_activity_at: string | null;
  proposal_pdf_path: string | null;
  mode: string | null;
  request_type: string | null;
  created_at: string;
  first_name: string | null;
  last_name: string | null;
  contact_email: string | null;
};

export type HelmMessage = {
  id: string;
  request_id: string;
  direction: "outbound" | "inbound" | null;
  channel: "email" | "whatsapp" | "note" | null;
  body: string | null;
  gmail_message_id: string | null;
  created_at: string;
};

/** CRM listing straight off helm_requests — the view lacks whatsapp/party/
 *  budget, which George's at-a-glance pipeline needs (2026-07-17). */
export type HelmCrmItem = HelmListItem & {
  client_title: string | null;
  client_whatsapp: string | null;
  party_size: string | null;
  budget: string | null;
  /** extraction->salon (views etc.) and extraction->supplier_threads, pulled
   *  as narrow JSON paths so the row stays light. */
  salon: {
    views?: number;
    last_at?: string;
    yachts?: Record<string, number>;
    dwell?: Record<string, number>;
    hold?: { yacht: string; at: string };
  } | null;
  supplier_threads: { email: string }[] | null;
  /** true when this client's email is already a newsletter subscriber
   *  (contacts.tags_v2 contains "newsletter") — George 2026-07-17. */
  on_newsletter: boolean;
  /** extraction->pipeline: sent_at, the 3-step follow-up plan, George's
   *  notes, wanted_nights (2026-07-24 pipeline upgrade). */
  pipeline: import("./helm/pipeline").HelmPipeline | null;
  /** Compact yacht lines for the list column ("M/Y ALTEA"), derived
   *  server-side from extraction->yachts so the client row stays tiny. */
  yacht_labels: string[];
  /** extraction->booking: the yacht they took, owner house (internal),
   *  payment status, white-label flag, linked Cabin, documents (2026-09-24). */
  booking: import("./helm/booking").HelmBooking;
};

export async function listHelmCrm(): Promise<HelmCrmItem[]> {
  return patiently("listHelmCrm", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .select(
        "id, status, client_title, client_name, client_surname, client_email, client_whatsapp, party_size, budget, occasion, dates_from, dates_to, area, follow_up_at, last_activity_at, proposal_pdf_path, mode, request_type, created_at, salon:extraction->salon, supplier_threads:extraction->supplier_threads, pipeline:extraction->pipeline, yachts_raw:extraction->yachts, booking:extraction->booking",
      )
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);

    // Which of these clients are already on the newsletter? One lightweight
    // lookup over contacts tagged "newsletter" (tags_v2 is jsonb). Best-effort:
    // a failure here must never break the pipeline list.
    const newsletterEmails = new Set<string>();
    try {
      // tags_v2 is jsonb, so the containment value must be JSON ('["newsletter"]'),
      // not a PG array literal ('{newsletter}') — hence .filter(cs) with a JSON
      // string rather than .contains([...]).
      const { data: nl } = await db
        .from("contacts")
        .select("email")
        .filter("tags_v2", "cs", JSON.stringify(["newsletter"]));
      for (const c of nl ?? []) {
        const e = (c as { email: string | null }).email?.trim().toLowerCase();
        if (e) newsletterEmails.add(e);
      }
    } catch {
      /* ignore — the badge just won't show */
    }

    return (data || []).map((r) => {
      // Derive the compact yacht lines server-side and DROP the raw array so
      // the client row stays tiny (extraction->yachts carries full dossiers).
      const raw = (r as { yachts_raw?: unknown }).yachts_raw;
      const yacht_labels: string[] = Array.isArray(raw)
        ? raw
            .map((y) =>
              yachtLabel(
                (y as { name?: string })?.name ?? null,
                (y as { type?: string })?.type ?? null,
              ),
            )
            .filter(Boolean)
        : [];
      const { yachts_raw: _drop, booking: bookingRaw, ...rest } = r as typeof r & { yachts_raw?: unknown; booking?: unknown };
      void _drop;
      return {
        first_name: null,
        last_name: null,
        contact_email: null,
        on_newsletter: newsletterEmails.has((r.client_email || "").trim().toLowerCase()),
        yacht_labels,
        booking: readBooking(bookingRaw),
        ...rest,
      };
    }) as HelmCrmItem[];
  });
}

export async function listHelm(): Promise<HelmListItem[]> {
  return patiently("listHelm", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_listing")
      .select("*")
      .order("last_activity_at", { ascending: false, nullsFirst: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });
}

// getRequest is what every Helm button calls (extract, import, generate,
// send, reply, share). It used to select "*", which drags proposal_json
// along: the approved proposal text, and on requests generated before
// 21/7 also the PDF's photos as base64, 20MB a row. Not one of those
// routes reads it (checked 14/9: only the Salon does, see below), yet the
// Nano database parsed and shipped it on every click, 7s worst case.
// Every column EXCEPT proposal_json, defined once below.
export async function getRequest(id: string) {
  return patiently("getRequest", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .select(REQUEST_LIGHT_COLS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });
}

/** The full row, proposal_json included. ONLY for the Salon (the online
 *  edition), which renders the approved text and prices from it. */
export async function getRequestWithProposal(id: string) {
  return patiently("getRequestWithProposal", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });
}

// Every column EXCEPT proposal_json — which bakes the PDF's base64 images and
// can be 20MB+. The request DETAIL page never reads proposal_json, so fetching
// it on every page load transferred tens of MB and timed the page out on the
// free-tier DB (2026-07-18: Christopher's 23MB row → "the desk could not load").
const REQUEST_LIGHT_COLS =
  "id,contact_id,status,client_name,client_email,client_whatsapp,brief,occasion,party_size,dates_from,dates_to,area,supplier_raw,mode,no_myba,show_ghost_credit,proposal_pdf_path,proposal_generated_at,vessel_photos,email_subject,email_intro,gmail_thread_id,gmail_last_message_id,last_activity_at,follow_up_at,won_reason,lost_reason,created_at,updated_at,client_title,client_surname,client_is_family,extraction,brochure_url,combined_media,request_type,central_agency_email,budget,special_requests,review_draft";

/** getRequest without the heavy proposal_json — for the detail page. */
export async function getRequestLight(id: string) {
  return patiently("getRequestLight", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .select(REQUEST_LIGHT_COLS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });
}

/** Is this one email already a newsletter subscriber? (contacts.tags_v2 has
 *  "newsletter"). Best-effort; false on any error. Used on the request detail
 *  header so George sees at once whether the client is on the list. */
export async function isEmailOnNewsletter(email: string | null | undefined): Promise<boolean> {
  const e = email?.trim().toLowerCase();
  if (!e) return false;
  try {
    const db = createServiceClient();
    const { data } = await db
      .from("contacts")
      .select("id")
      .ilike("email", e)
      .filter("tags_v2", "cs", JSON.stringify(["newsletter"]))
      .limit(1);
    return !!(data && data.length);
  } catch {
    return false;
  }
}

export async function getMessages(requestId: string): Promise<HelmMessage[]> {
  return patiently("getMessages", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_messages")
      .select("*")
      .eq("request_id", requestId)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return (data as HelmMessage[]) ?? [];
  });
}

export type CreateHelmInput = {
  client_name?: string;
  client_title?: string;
  client_surname?: string;
  client_is_family?: boolean;
  client_email?: string;
  client_whatsapp?: string;
  brief?: string;
  occasion?: string;
  party_size?: string;
  dates_from?: string | null;
  dates_to?: string | null;
  area?: string;
  budget?: string;
  special_requests?: string;
  supplier_raw?: string;
  mode?: "single" | "combined" | null;
  request_type?: "direct_client" | "travel_agent" | null;
  no_myba?: boolean;
  show_ghost_credit?: boolean;
  /** What the visitor looked at on georgeyachts.com before writing
   *  (2026-10-03): the last pages, the yachts, minutes on site, where they
   *  came from. Stored at extraction.visitor; never shown to the client. */
  extraction?: Record<string, unknown>;
  actorEmail: string;
};

export async function createRequest(input: CreateHelmInput) {
  const db = createServiceClient();
  // actorEmail is recorded for future audit; not persisted in this skeleton.
  const { actorEmail: _actorEmail, ...rest } = input;
  void _actorEmail;

  // Plan item 13 (2026-10-08): whichever door the request came through,
  // a brief that mentions ChatGPT (or another assistant) marks the request
  // at extraction.ai_source so it can be seen and counted.
  if (!readAiSource(rest.extraction)) {
    const visitor = rest.extraction && typeof rest.extraction === "object" ? (rest.extraction as { visitor?: { arrived_from?: string } }).visitor : undefined;
    const ai = detectAiSource({ brief: rest.brief, arrivedFrom: visitor?.arrived_from ?? "" });
    if (ai) rest.extraction = { ...(rest.extraction || {}), ai_source: ai };
  }

  // Link to the shared contacts hub when we have an email.
  let contactId: string | null = null;
  const clientEmail = rest.client_email?.trim().toLowerCase() || null;
  if (clientEmail) {
    const { first, last } = splitName(rest.client_name);
    const c = await upsertContactByEmail({
      email: clientEmail,
      firstName: first,
      lastName: last,
      source: "website_inquiry",
    });
    contactId = c?.id ?? null;
  }

  const { data, error } = await db
    .from("helm_requests")
    .insert({
      ...rest,
      client_email: clientEmail,
      contact_id: contactId,
      status: "new",
    })
    .select()
    .single();
  if (error) throw new Error(error.message);

  // Seed the conversation log with the brief as an internal note,
  // so the detail page has context from the start.
  if (rest.brief && rest.brief.trim()) {
    await db.from("helm_messages").insert({
      request_id: data.id,
      direction: null,
      channel: "note",
      body: rest.brief.trim(),
    });
  }

  return data;
}

export async function updateRequest(id: string, patch: Record<string, unknown>) {
  return patiently("updateRequest", async () => {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .update({
        ...patch,
        updated_at: new Date().toISOString(),
        last_activity_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select(REQUEST_LIGHT_COLS)
      .single();
    if (error) throw new Error(error.message);
    return data;
  });
}

export async function addNote(requestId: string, body: string) {
  const db = createServiceClient();
  const { error } = await db.from("helm_messages").insert({
    request_id: requestId,
    direction: null,
    channel: "note",
    body,
  });
  if (error) throw new Error(error.message);
  await db
    .from("helm_requests")
    .update({ last_activity_at: new Date().toISOString() })
    .eq("id", requestId);
}

// Step 3 — store the AI extraction (pre-confirm, no math done yet).
export async function saveExtraction(id: string, extraction: unknown) {
  return patiently("saveExtraction", async () => {
    const db = createServiceClient();
    const { error } = await db
      .from("helm_requests")
      .update({ extraction, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw new Error(error.message);
  });
}

// Step 3 — store the generated proposal + email draft; advance to 'drafted'.
export async function saveGenerated(
  id: string,
  fields: {
    proposal_json: unknown;
    proposal_pdf_path: string;
    email_subject: string;
    email_intro: string;
    mode: "single" | "combined";
    client_name?: string | null;
  },
) {
  const db = createServiceClient();
  const { error } = await db
    .from("helm_requests")
    .update({
      proposal_json: fields.proposal_json,
      proposal_pdf_path: fields.proposal_pdf_path,
      proposal_generated_at: new Date().toISOString(),
      email_subject: fields.email_subject,
      email_intro: fields.email_intro,
      mode: fields.mode,
      ...(fields.client_name ? { client_name: fields.client_name } : {}),
      status: "drafted",
      last_activity_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// Feature 2 — send / reply logging.
export async function logHelmMessage(
  requestId: string,
  msg: {
    direction: "outbound" | "inbound" | null;
    channel: "email" | "whatsapp" | "note";
    body: string;
    gmail_message_id?: string | null;
  },
) {
  const db = createServiceClient();
  const { error } = await db.from("helm_messages").insert({
    request_id: requestId,
    direction: msg.direction,
    channel: msg.channel,
    body: msg.body,
    gmail_message_id: msg.gmail_message_id ?? null,
  });
  if (error) throw new Error(error.message);
}

// After a proposal email is sent: store thread refs, advance to Sent, and set
// the 4-day follow-up. (The actual Gmail send happens in the send route.)
export async function markRequestSent(
  id: string,
  fields: {
    gmail_thread_id: string;
    gmail_last_message_id: string;
    email_subject: string;
    email_intro: string;
  },
) {
  const db = createServiceClient();
  const nowIso = new Date().toISOString();

  // 2026-07-24 pipeline upgrade: the moment the proposal leaves, stamp
  // sent_at and lay down the 3-step follow-up plan scaled by how close the
  // charter is (see suggestFollowUps). follow_up_at mirrors step 1, so the
  // existing daily reminder cron keeps working unchanged. A re-send keeps
  // the ORIGINAL plan (George may have hand-tuned the dates).
  const { data: row } = await db
    .from("helm_requests")
    .select("extraction, dates_from, client_whatsapp")
    .eq("id", id)
    .maybeSingle();
  const extraction = (row?.extraction as Record<string, unknown> | null) ?? {};
  const pipeline = readPipeline(extraction);
  if (!pipeline.sent_at) pipeline.sent_at = nowIso;
  // 2026-11-16: build the plan only when there is none (the old `!== 3` test
  // rebuilt every hand-tuned 4-6 step plan on a re-send), and build it on the
  // research cadence in the client's own time zone.
  if (!pipeline.fu || pipeline.fu.length === 0) {
    const fs = readFollowupSettings(extraction);
    pipeline.fu = suggestFollowUps(nowIso, row?.dates_from ?? null, {
      tz: fs.tz, phone: row?.client_whatsapp ?? null, earlyBookingDeadline: fs.early_booking_deadline,
    });
  }
  const followUp = nextDueTimestamp(pipeline.fu) ?? new Date(Date.now() + 4 * 86400000).toISOString();

  const { error } = await db
    .from("helm_requests")
    .update({
      gmail_thread_id: fields.gmail_thread_id,
      gmail_last_message_id: fields.gmail_last_message_id,
      email_subject: fields.email_subject,
      email_intro: fields.email_intro,
      status: "sent",
      follow_up_at: followUp,
      last_activity_at: nowIso,
      updated_at: nowIso,
      extraction: { ...extraction, pipeline },
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// 2026-07-24 — read-modify-write of extraction.pipeline (single-user app,
// races acceptable). Returns the merged pipeline. `syncFollowUpAt` mirrors
// follow_up_at to the earliest not-done step whenever the plan changes.
export async function mergePipeline(
  id: string,
  patch: Partial<HelmPipeline>,
  opts: { syncFollowUpAt?: boolean } = {},
): Promise<HelmPipeline> {
  const db = createServiceClient();
  const { data: row, error: readErr } = await db
    .from("helm_requests")
    .select("extraction")
    .eq("id", id)
    .maybeSingle();
  if (readErr) throw new Error(readErr.message);
  const extraction = (row?.extraction as Record<string, unknown> | null) ?? {};
  const pipeline: HelmPipeline = { ...readPipeline(extraction), ...patch };
  const update: Record<string, unknown> = {
    extraction: { ...extraction, pipeline },
    updated_at: new Date().toISOString(),
  };
  if (opts.syncFollowUpAt) update.follow_up_at = nextDueTimestamp(pipeline.fu);
  const { error } = await db.from("helm_requests").update(update).eq("id", id);
  if (error) throw new Error(error.message);
  return pipeline;
}

/** 2026-11-16 — merge George's follow-up facts (time zone, option expiry,
 *  early-booking deadline, extra addresses, client's own date) into
 *  extraction.followup. Same read-merge-write as mergePipeline; no migration. */
export async function mergeFollowup(id: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  const db = createServiceClient();
  const { data: row, error: readErr } = await db.from("helm_requests").select("extraction").eq("id", id).maybeSingle();
  if (readErr) throw new Error(readErr.message);
  const extraction = (row?.extraction as Record<string, unknown> | null) ?? {};
  const cur = (extraction.followup && typeof extraction.followup === "object" ? extraction.followup : {}) as Record<string, unknown>;
  const followup = { ...cur, ...patch };
  const { error } = await db
    .from("helm_requests")
    .update({ extraction: { ...extraction, followup }, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return followup;
}

/** 2026-12-03 — the yacht the client has in mind (extraction.yacht_in_mind).
 *  Touches that one key, read fresh; "" removes it. `onlyIfEmpty` never
 *  overwrites what is already there (a second form submit). */
export async function setYachtInMind(id: string, value: unknown, opts: { onlyIfEmpty?: boolean } = {}): Promise<string> {
  const db = createServiceClient();
  const { data: row, error: readErr } = await db.from("helm_requests").select("extraction").eq("id", id).maybeSingle();
  if (readErr) throw new Error(readErr.message);
  if (!row) throw new Error("not-found");
  const extraction = (row.extraction as Record<string, unknown> | null) ?? {};
  const cur = readYachtInMind(extraction);
  const next = cleanYachtInMind(value);
  if (next === cur || (opts.onlyIfEmpty && (cur || !next))) return cur;
  const { yacht_in_mind: _old, ...rest } = extraction;
  void _old;
  const { error } = await db
    .from("helm_requests")
    .update({ extraction: next ? { ...rest, yacht_in_mind: next } : rest, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return next;
}

// Addition B — media (Cloudinary URLs or pasted links) on the request.
type VesselPhotoRow = { url: string; source: "upload" | "link"; caption?: string };

export async function addVesselPhoto(id: string, photo: VesselPhotoRow) {
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("vessel_photos").eq("id", id).maybeSingle();
  const cur: VesselPhotoRow[] = Array.isArray(data?.vessel_photos) ? data!.vessel_photos : [];
  if (!cur.some((p) => p?.url === photo.url)) cur.push(photo);
  const { error } = await db
    .from("helm_requests")
    .update({ vessel_photos: cur, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return cur;
}

export async function removeVesselPhoto(id: string, url: string) {
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("vessel_photos").eq("id", id).maybeSingle();
  const cur: VesselPhotoRow[] = (Array.isArray(data?.vessel_photos) ? data!.vessel_photos : []).filter(
    (p: VesselPhotoRow) => p?.url !== url,
  );
  const { error } = await db
    .from("helm_requests")
    .update({ vessel_photos: cur, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return cur;
}

// Feature 1 (combined multi-yacht) — per-yacht media, keyed by yacht index:
//   { "0": { main_url, brochure_url }, "1": {...} }  (combined_media jsonb)
type CombinedMediaEntry = { main_url?: string | null; brochure_url?: string | null; extra_urls?: string[] | null };

// Gallery strip (Helm v2): append ONE extra photo URL to a combined yacht's
// media (cap 3, deduped). Read-modify-write because extra_urls is an array.
export async function appendCombinedExtraUrl(id: string, index: number, url: string) {
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("combined_media").eq("id", id).maybeSingle();
  const cur: Record<string, CombinedMediaEntry> =
    data?.combined_media && typeof data.combined_media === "object" ? data.combined_media : {};
  const key = String(index);
  const existing = Array.isArray(cur[key]?.extra_urls) ? (cur[key]!.extra_urls as string[]) : [];
  // Salon gallery carousel takes up to 24; the PDF strip still prints the first 3.
  const next = [...new Set([...existing, url.trim()])].slice(0, 24);
  return setCombinedMedia(id, index, { extra_urls: next });
}

export async function removeCombinedExtraUrl(id: string, index: number, url: string) {
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("combined_media").eq("id", id).maybeSingle();
  const cur: Record<string, CombinedMediaEntry> =
    data?.combined_media && typeof data.combined_media === "object" ? data.combined_media : {};
  const key = String(index);
  const existing = Array.isArray(cur[key]?.extra_urls) ? (cur[key]!.extra_urls as string[]) : [];
  const next = existing.filter((u) => u !== url);
  return setCombinedMedia(id, index, { extra_urls: next });
}

export async function setCombinedMedia(id: string, index: number, patch: CombinedMediaEntry) {
  const db = createServiceClient();
  const { data } = await db.from("helm_requests").select("combined_media").eq("id", id).maybeSingle();
  const cur: Record<string, CombinedMediaEntry> =
    data?.combined_media && typeof data.combined_media === "object" ? data.combined_media : {};
  const key = String(index);
  const next = { ...(cur[key] || {}), ...patch };
  // drop nulled fields so removal actually clears them (empty arrays too)
  for (const k of Object.keys(next) as (keyof CombinedMediaEntry)[]) {
    const v = next[k];
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
  }
  cur[key] = next;
  const { error } = await db
    .from("helm_requests")
    .update({ combined_media: cur, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
  return cur;
}

export async function setBrochureUrl(id: string, url: string | null) {
  const db = createServiceClient();
  const { error } = await db
    .from("helm_requests")
    .update({ brochure_url: url, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

// Hard delete (cascades to helm_messages). The Helm holds no
// post-sale record worth preserving the way a completed Cabin does,
// and George wants to clear test fixtures cleanly. If a soft-delete
// is ever needed, add a deleted_at column + filter the view.
export async function deleteRequest(id: string): Promise<{ ok: true }> {
  const db = createServiceClient();
  const { error } = await db.from("helm_requests").delete().eq("id", id);
  if (error) throw new Error(error.message);
  return { ok: true };
}
