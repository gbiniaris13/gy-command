// /api/hooks/app-helm-booking
//
// The booking of a won request, from George's own app, the Command Center
// (2026-12-29). The same code as the Helm's Booking panel and its column in
// the list.
//
//   POST JSON { move, ref, … }:
//     list       the booking of every won request (no ref)
//     read       the panel: facts, papers, Cabin, Drive
//     save       yacht, owning house, payment, notes, white label
//     linkCabin, unlinkCabin, createCabin, syncDrive
//     drafts     the two next-step letters. NOTHING is sent
//     open       the bytes of one paper
//     remove     one paper leaves the booking; its Drive copy stays
//   POST the raw bytes of a new paper, with the headers
//     x-move: add, x-ref, x-doc-type, x-doc-name (percent encoded)
//
// The owning house is his own note about the yacht and goes only to his app.
// The columns are named one by one.

import { NextRequest, type NextResponse } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { getRequestLight } from "@/lib/helm-admin";
import { bookingHasContent, DOC_LABEL, DOC_TYPES, PAYMENT_STATUSES, readBooking, safeFileName, type HelmBooking } from "@/lib/helm/booking";
import { actBooking, bookingPanel } from "@/lib/helm/booking-act";
import { addBookingDoc, openBookingDoc, removeBookingDoc } from "@/lib/helm/booking-docs-act";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // a paper also goes to Drive, as on the Helm's page

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOC_ID = /^[\w-]{1,64}$/;
const MAX_BODY = 20_000;
const MAX_FILE = Math.floor(3.8 * 1024 * 1024);
const MAX = { vessel: 200, owner_company: 200, payment_notes: 2000 };
const TWICE_MS = 10 * 60_000;
const KINDS: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
const FIELDS = new Set(["vessel", "owner_company", "payment_status", "payment_notes", "white_label"]);
type Field = "vessel" | "owner_company" | "payment_status" | "payment_notes" | "white_label";

type Asked = Record<string, unknown>;
type Said = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bad = () => answer({ error: "bad_request" }, 400);
const notFound = () => answer({ error: "not_found" }, 404);
const again = () => answer({ error: "try_again" }, 502);
const no = (why: string, more: Said = {}) => answer({ ok: false, why, ...more });

/** The request the Helm's own code reads, carrying what the app asked. */
const asPage = (body: Said) =>
  new Request("http://helm.door/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Runs what the Helm's page runs, and reads its answer. */
async function ran(reply: Promise<NextResponse>): Promise<{ status: number; said: Said }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Said };
}

// ── What the app reads ─────────────────────────────────────────────────────

function paperOf(d: Said) {
  const type = text(d.type) as keyof typeof DOC_LABEL;
  return {
    id: String(d.id),
    type,
    label: DOC_LABEL[type] ?? type,
    name: String(d.name),
    size: Number(d.size) || 0,
    mime: String(d.mime),
    at: moment(d.uploaded_at),
    drive: line(d.drive_link, 500),
    driveError: line(d.drive_error, 200),
  };
}

/** The panel as it now stands, or the answer that says why not. */
async function panel(id: string, more: Said = {}): Promise<NextResponse> {
  const { status, said } = await ran(bookingPanel(id));
  if (status !== 200) return status === 404 ? notFound() : again();
  const r = await getRequestLight(id);
  if (!r) return notFound();
  const b = said.booking as HelmBooking;
  const c = said.cabin as Said | null;
  const on = (said.drive as { granted?: boolean })?.granted === true;
  const documents = (b.documents as unknown as Said[]).map(paperOf);
  return answer({
    ok: true,
    booking: {
      stage: r.status || "new",
      vessel: b.vessel,
      owner_company: b.owner_company,
      payment_status: b.payment_status,
      payment_notes: b.payment_notes,
      white_label: b.white_label,
      cabin_id: b.cabin_id,
      cabin: c
        ? {
            id: String(c.id),
            status: line(c.status, 40),
            vessel: line(c.vessel_name, 200),
            from: day(c.charter_period_from),
            to: day(c.charter_period_to),
            charterer: line(c.principal_charterer_name, 200),
            myba: line(c.myba_contract_number, 80),
            deleted: !!c.deleted_at,
          }
        : null,
      cabins: (said.cabins as Said[]).map((x) => ({ id: String(x.id), label: String(x.label), status: line(x.status, 40) })),
      documents,
      drive: { on, folder: line(b.drive_folder_link, 500), waiting: documents.filter((d) => !d.drive).length },
    },
    ...more,
  });
}

/** Every request that is won or already carries something of a booking. */
async function list() {
  const { data, error } = await createServiceClient()
    .from("helm_requests")
    .select("id, status, booking:extraction->booking")
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) return again();
  const bookings = ((data ?? []) as { id: string; status: string | null; booking: unknown }[]).flatMap((r) => {
    const b = readBooking(r.booking);
    if (r.status !== "won" && !bookingHasContent(b)) return [];
    return [{
      ref: r.id,
      stage: r.status || "new",
      vessel: b.vessel,
      owner_company: b.owner_company,
      payment_status: b.payment_status,
      white_label: b.white_label,
      cabin_id: b.cabin_id,
      documents: b.documents.length,
      types: Array.from(new Set(b.documents.map((d) => d.type))),
      drive_folder: b.drive_folder_link,
    }];
  });
  return answer({ ok: true, bookings });
}

// ── What he does ───────────────────────────────────────────────────────────

/** A field as the Helm keeps it, or undefined when it is not one that can be kept. */
function kept(key: Field, v: unknown): string | boolean | undefined {
  if (key === "white_label") return typeof v === "boolean" ? v : undefined;
  if (key === "payment_status") return (PAYMENT_STATUSES as readonly string[]).includes(String(v)) ? String(v) : undefined;
  if (v === null) return "";
  if (typeof v !== "string") return undefined;
  return key === "payment_notes" ? v : v.trim();
}

async function save(id: string, b: HelmBooking, asked: Asked) {
  const fields = asked.fields as Asked | null;
  const was = asked.was as Asked | null;
  if (!fields || !was || typeof fields !== "object" || typeof was !== "object" || Array.isArray(fields)) return bad();
  const keys = Object.keys(fields);
  if (!keys.length || keys.some((k) => !FIELDS.has(k))) return bad();
  const patch: Said = {};
  let changed = false;
  for (const key of keys as Field[]) {
    const to = kept(key, fields[key]);
    const saw = kept(key, was[key]);
    if (to === undefined || saw === undefined) return bad();
    if (key !== "white_label" && key !== "payment_status" && String(to).length > MAX[key]) return no("too_long", { field: key });
    const now = b[key] ?? "";
    if (now === to) continue; // it is so already: the first answer may have been lost
    if (now !== saw) changed = true;
    patch[key] = to;
  }
  if (changed) return no("changed");
  if (!Object.keys(patch).length) return panel(id);
  const { status } = await ran(actBooking(asPage({ action: "save", ...patch }), id));
  return status === 200 ? panel(id) : again();
}

async function act(id: string, r: NonNullable<Awaited<ReturnType<typeof getRequestLight>>>, asked: Asked): Promise<NextResponse | Response> {
  const b = readBooking(r.extraction);
  const doc = text(asked.doc);
  switch (asked.move) {
    case "read":
      return panel(id);

    case "save":
      return save(id, b, asked);

    case "linkCabin": {
      const cabin = text(asked.cabin);
      if (!UUID.test(cabin)) return bad();
      if (b.cabin_id === cabin) return panel(id);
      if ((b.cabin_id ?? "") !== text(asked.was)) return no("changed");
      const { status } = await ran(actBooking(asPage({ action: "link_cabin", cabin_id: cabin }), id));
      if (status === 404) return no("cabin_gone");
      return status === 200 ? panel(id) : again();
    }

    case "unlinkCabin": {
      if (!b.cabin_id) return panel(id);
      if (b.cabin_id !== text(asked.was)) return no("changed");
      const { status } = await ran(actBooking(asPage({ action: "link_cabin", cabin_id: null }), id));
      return status === 200 ? panel(id) : again();
    }

    case "createCabin": {
      const { status, said } = await ran(actBooking(asPage({ action: "create_cabin", vessel: text(asked.vessel).slice(0, MAX.vessel) }), id));
      if (status === 200) return panel(id);
      // The web's own words for what is missing.
      if (status === 409) return no("linked", { say: text(said.error) });
      return status === 400 ? no("missing", { say: text(said.error) }) : again();
    }

    case "syncDrive": {
      const { status, said } = await ran(actBooking(asPage({ action: "sync_drive" }), id));
      if (status === 409) return no("drive_off", { say: text(said.message) });
      return status === 200 ? panel(id, { synced: Number(said.synced) || 0 }) : again();
    }

    case "drafts": {
      const yacht = text(asked.yacht);
      if (yacht.length > MAX.vessel) return bad();
      if (!yacht) return no("no_yacht", { say: "Type the chosen yacht first." });
      const { status, said } = await ran(actBooking(asPage({ action: "generate", chosen_yacht: yacht }), id));
      if (status !== 200) return again();
      return answer({ ok: true, agency_request: text(said.agency_request), confirmation: text(said.confirmation) });
    }

    case "open": {
      if (!DOC_ID.test(doc)) return bad();
      const file = await openBookingDoc(id, doc);
      if (file.status === 404) return notFound();
      if (file.status !== 200) return again();
      const headers = new Headers(file.headers);
      headers.set("cache-control", "no-store");
      // Sent on as a stream: a paper that came by email can be large.
      return new Response(file.body, { status: 200, headers });
    }

    case "remove": {
      if (!DOC_ID.test(doc)) return bad();
      // Gone already is what he asked for: the first answer may have been lost.
      if (!b.documents.some((d) => d.id === doc)) return panel(id);
      const { status } = await ran(removeBookingDoc(id, doc));
      return status === 200 ? panel(id) : again();
    }

    default:
      return bad();
  }
}

// ── A new paper ────────────────────────────────────────────────────────────

async function add(req: NextRequest) {
  const id = req.headers.get("x-ref") ?? "";
  const type = req.headers.get("x-doc-type") ?? "";
  if (!UUID.test(id) || !(DOC_TYPES as readonly string[]).includes(type)) return bad();
  const mime = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!Object.hasOwn(KINDS, mime)) return no("kind");
  let name = "";
  try {
    name = decodeURIComponent(req.headers.get("x-doc-name") ?? "").trim().slice(-200);
  } catch {
    return bad();
  }
  name ||= `${type}.${KINDS[mime]}`;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE) return no("too_big");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return bad();
  if (bytes.length > MAX_FILE) return no("too_big");

  const r = await getRequestLight(id);
  if (!r) return notFound();
  // The same paper a moment ago: the answer was lost on the way, and he sent it again.
  const same = readBooking(r.extraction).documents.find((d) =>
    d.name === safeFileName(name) && d.size === bytes.length && d.type === type && Date.parse(d.uploaded_at) > Date.now() - TWICE_MS);
  if (same) return panel(id, { added: same.id });

  const form = new FormData();
  form.append("file", new File([bytes], name, { type: mime }));
  form.append("type", type);
  const { status, said } = await ran(addBookingDoc(new Request("http://helm.door/", { method: "POST", body: form }), id));
  if (status !== 200) return status === 404 ? notFound() : again();
  return panel(id, { added: String((said.doc as Said).id) });
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  try {
    if (req.headers.get("x-move") === "add") return await add(req);

    let asked: Asked;
    try {
      const raw = await req.text();
      const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
      if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
      asked = body as Asked;
    } catch {
      return bad();
    }
    if (asked.move === "list") return await list();
    const id = String(asked.ref ?? "");
    if (!UUID.test(id)) return bad();

    const r = await getRequestLight(id);
    if (!r) return notFound();
    return await act(id, r, asked);
  } catch {
    return again();
  }
}
