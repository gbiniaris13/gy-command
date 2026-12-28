// src/lib/app-door.ts
// 2026-12-28 - what every door for George's own app, the Command Center, needs:
// who is asking, and how an answer leaves.
//
// There is no key of its own here. The app sends George's own session, and the
// app's server says whether that session belongs to the office.

import { NextResponse } from "next/server";

// The app's own server. Fixed here: it is never taken from the request.
const APP_SERVER = "https://ltwhtpiydyemnqtdniex.supabase.co";
const ASK_TIMEOUT_MS = 8000;
const TOKEN = /^[\w-]+\.[\w-]+\.[\w-]+$/;

export const answer = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });

/** true: it is George. false: it is not. null: the app's server did not answer. */
async function isGeorge(headers: Headers): Promise<boolean | null> {
  const token = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const key = (headers.get("apikey") ?? "").trim();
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

/** The answer for anyone who is not George, or null when it is him. */
export async function refusal(headers: Headers): Promise<NextResponse | null> {
  const george = await isGeorge(headers);
  if (george === null) return answer({ error: "try_again" }, 503);
  return george ? null : answer({ error: "unauthorized" }, 401);
}

/** "2027-07-10", or null for anything that is not a real day. */
export function day(v: unknown): string | null {
  const s = typeof v === "string" ? v.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}

/** A moment as the app reads it, or null. */
export function moment(v: unknown): string | null {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** One line of text, tidy and no longer than it should be, or null. */
export const line = (v: unknown, max: number): string | null =>
  (typeof v === "string" ? v : "").replace(/\s+/g, " ").trim().slice(0, max).trim() || null;
