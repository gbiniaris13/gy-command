// GET /api/hooks/app-requests
//
// The open requests of The Helm, for the "New client" page of George's own
// app, the Command Center (2026-12-28). He picks a request there and the
// form fills with what The Helm already knows, so nothing is typed twice.
//
// Read only. Nothing here writes to The Helm, and no other method exists.
//
// Open means: not lost, not a test, an own row or a sales pitch (the same
// rule The Logbook uses), and not a week that has already passed. The ones
// that are won come first, because that is when a client is invited.
//
// What goes out for each request: its id, stage, name, email, phone, the
// yacht when it is known which one, the dates, the area. Never the budget,
// the brief, the notes, the supplier's text or the house that owns the
// yacht: the app has no use for them.
//
// NEVER proposal_json, never the whole extraction, and never "*": those
// columns are megabytes per row. The columns are named one by one below.
//
// Who may ask: George, signed in to his app. The app's own server says who
// is calling.

import { NextRequest, NextResponse } from "next/server";
import { notARequest } from "@/lib/logbook";
import { helmDisplayName } from "@/lib/helm/addressing";
import { isFlexibleWindow, yachtLabel } from "@/lib/helm/pipeline";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

// The app's own server. Fixed here: it is never taken from the request.
const APP_SERVER = "https://ltwhtpiydyemnqtdniex.supabase.co";
const ASK_TIMEOUT_MS = 8000;
const MAX_ROWS = 300;

const COLUMNS =
  "id, created_at, status, request_type, client_name, client_surname, client_email, client_whatsapp, " +
  "dates_from, dates_to, area, vessel:extraction->booking->>vessel, " +
  "one_name:extraction->yachts->0->vessel_name->>value, one_type:extraction->yachts->0->vessel_type->>value, " +
  "two_name:extraction->yachts->1->vessel_name->>value";
// Read only to leave a row out. It never goes out itself.
const ONLY_TO_EXCLUDE = "brief";

type Row = {
  id: string;
  created_at: string | null;
  status: string | null;
  request_type: string | null;
  client_name: string | null;
  client_surname: string | null;
  client_email: string | null;
  client_whatsapp: string | null;
  dates_from: string | null;
  dates_to: string | null;
  area: string | null;
  vessel: string | null;
  one_name: string | null;
  one_type: string | null;
  two_name: string | null;
  brief: string | null;
};

const TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const EMAIL = /[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// "Athens to Mykonos", and not a sentence that happens to hold the word.
const FROM_AND_TO = /^[\p{L}][\p{L} .'’()\/-]{1,38} to [\p{L}][\p{L} .'’()\/-]{1,38}$/iu;

const STAGE_ORDER: Record<string, number> = { won: 0, negotiating: 1, in_conversation: 2 };

const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

/** true: it is George. false: it is not. null: the app's server did not answer. */
async function isGeorge(req: NextRequest): Promise<boolean | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const key = (req.headers.get("apikey") ?? "").trim();
  if (!key || key.length > 512 || token.length > 4096 || !TOKEN.test(token)) return false;
  try {
    const reply = await fetch(`${APP_SERVER}/rest/v1/staff?select=user_id&limit=1`, {
      headers: { apikey: key, authorization: `Bearer ${token}`, accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (reply.status >= 500 || reply.status === 429) return null;
    if (reply.status !== 200) return false;
    const rows: unknown = await reply.json();
    return Array.isArray(rows) && rows.length === 1 && typeof (rows[0] as { user_id?: unknown })?.user_id === "string";
  } catch {
    return null;
  }
}

const day = (v: string | null) => (v && DAY.test(v.slice(0, 10)) ? v.slice(0, 10) : null);
const text = (v: string | null, max: number) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || null;

function forTheApp(r: Row) {
  const from = day(r.dates_from);
  const to = day(r.dates_to);
  const nights = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) : null;
  const name = helmDisplayName({ client_name: r.client_name, client_surname: r.client_surname });
  const area = text(r.area, 120);
  // The yacht they took. Before that, only a proposal with one yacht in it says which one.
  const yacht = text(r.vessel, 80) ?? (r.two_name ? null : text(yachtLabel(r.one_name, r.one_type), 80));
  return {
    ref: String(r.id),
    stage: r.status || "new",
    agent: r.request_type === "travel_agent",
    name: name === "(unnamed)" ? null : text(name, 120),
    email: (r.client_email ?? "").match(EMAIL)?.[0].toLowerCase() ?? null,
    phone: text(r.client_whatsapp, 40),
    yacht,
    from,
    to,
    // "Some week between these days", not a charter of thirty nights.
    window: isFlexibleWindow(nights),
    area,
    route: area && FROM_AND_TO.test(area) ? area : null,
  };
}

export async function GET(req: NextRequest) {
  const george = await isGeorge(req);
  if (george === null) return answer({ error: "try_again" }, 503);
  if (!george) return answer({ error: "unauthorized" }, 401);
  try {
    const { data, error } = await createServiceClient()
      .from("helm_requests")
      .select(`${COLUMNS}, ${ONLY_TO_EXCLUDE}`)
      .neq("status", "lost")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(MAX_ROWS);
    if (error) throw new Error(error.message);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Athens" });
    const rows = ((data ?? []) as unknown as Row[]).filter((r) => {
      if (notARequest(r)) return false;
      const last = day(r.dates_to) ?? day(r.dates_from);
      return !last || last >= today;
    });
    const order = (r: Row) => STAGE_ORDER[r.status ?? ""] ?? 3;
    // Array sort is stable: inside a stage the newest stays first.
    rows.sort((a, b) => order(a) - order(b));
    return answer({ ok: true, requests: rows.map(forTheApp) });
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
