// /api/hooks/app-helm-card
//
// The card of a request in George's own app, the Command Center (2026-12-29).
//
//   POST { move, … }. The moves:
//     people   the address book of the "new request" form
//     create   a new request, as the Helm's own form makes one
//     read     { ref }  what they asked for and what they looked at
//     save     { ref, was, now }  only the fields he changed. When one of them
//              is no longer what he saw, nothing is written: "changed"
//     mind     { ref, text }     the yacht they have in mind
//     nights   { ref, nights }   what they want inside a flexible period
//     delete   { ref }           for good, with its conversation
//
// Each runs the same code as the Helm's own page.

import { NextRequest } from "next/server";
import { answer, day, refusal } from "@/lib/app-door";
import { one } from "@/lib/app-helm";
import { createRequest, deleteRequest, getRequestLight, setYachtInMind, updateRequest, type CreateHelmInput } from "@/lib/helm-admin";
import { aboutOf, cardOf, DAYS, SWITCHES, TEXTS, type About, type Light } from "@/lib/helm/app-card";
import { suggestContacts } from "@/lib/helm/contacts-suggest";
import { actFollowup } from "@/lib/helm/followup/act";
import { YACHT_IN_MIND_MAX } from "@/lib/helm/yacht-in-mind";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 120_000;
const TITLES = new Set(["Mr", "Mrs", "Ms", "Dr", "Mx"]);
const TWICE_MS = 10 * 60_000;
const ACTOR = "george@georgeyachts.com";

type Asked = Record<string, unknown>;
const bad = () => answer({ error: "bad_request" }, 400);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Fields as the app sends them, checked one by one. null: something is not right. */
function fields(v: unknown): Partial<About> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, value] of Object.entries(v)) {
    if (has(TEXTS, k)) {
      if (typeof value !== "string" || value.length > TEXTS[k as keyof typeof TEXTS][1]) return null;
      if (k === "title" && !TITLES.has(value)) return null;
      out[k] = value;
    } else if (has(DAYS, k)) {
      if (value !== null && !day(value)) return null;
      out[k] = value;
    } else if (has(SWITCHES, k) || k === "agent" || k === "combined") {
      if (typeof value !== "boolean") return null;
      out[k] = value;
    } else return null;
  }
  return out as Partial<About>;
}

/** The app's names, as the columns of a request. */
function columns(a: Partial<About>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) {
    if (has(TEXTS, k)) out[TEXTS[k as keyof typeof TEXTS][0]] = v;
    else if (has(DAYS, k)) out[DAYS[k as keyof typeof DAYS]] = v || null;
    else if (has(SWITCHES, k)) out[SWITCHES[k as keyof typeof SWITCHES]] = v;
    else if (k === "agent") out.request_type = v ? "travel_agent" : "direct_client";
    else if (k === "combined") out.mode = v ? "combined" : "single";
  }
  return out;
}

async function create(asked: Asked) {
  const now = fields(asked.now);
  const supplier = typeof asked.supplier === "string" ? asked.supplier : "";
  if (!now) return bad();
  // A request needs at least something to identify it, as on the Helm's form.
  if (!now.first?.trim() && !now.email?.trim() && !supplier.trim()) return answer({ ok: false, why: "nobody" });
  const input = { ...columns(now), supplier_raw: supplier, actorEmail: ACTOR } as CreateHelmInput;

  // Pressed twice, or the first answer was lost on the way: the same request, not a second one.
  let same = createServiceClient().from("helm_requests").select("id, client_name, client_surname, brief, dates_from")
    .gte("created_at", new Date(Date.now() - TWICE_MS).toISOString());
  if (now.email?.trim()) same = same.eq("client_email", now.email.trim().toLowerCase());
  const { data, error } = await same.order("created_at", { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  const twin = ((data ?? []) as Record<string, unknown>[]).find((r) =>
    (r.client_name ?? "") === (now.first ?? "") && (r.client_surname ?? "") === (now.surname ?? "") &&
    (r.brief ?? "") === (now.brief ?? "") && day(r.dates_from) === (now.from ?? null));
  const id = twin ? String(twin.id) : String((await createRequest(input)).id);
  return answer({ ok: true, ref: id, file: await one(id) });
}

async function save(id: string, r: Light, asked: Asked) {
  const was = fields(asked.was), now = fields(asked.now);
  if (!was || !now || !Object.keys(now).length || Object.keys(now).some((k) => !has(was, k))) return bad();
  const stands = aboutOf(r) as Record<string, unknown>;
  const wanted = now as Record<string, unknown>, seen = was as Record<string, unknown>;
  const open = Object.keys(now).filter((k) => stands[k] !== wanted[k]);
  if (open.some((k) => stands[k] !== seen[k])) {
    return answer({ ok: false, why: "changed", file: await one(id), card: await cardOf(id, r) });
  }
  if (open.length) await updateRequest(id, columns(Object.fromEntries(open.map((k) => [k, wanted[k]])) as Partial<About>));
  return whole(id);
}

async function whole(id: string) {
  const r = await getRequestLight(id);
  const file = r && await one(id);
  if (!r || !file) return answer({ error: "not_found" }, 404);
  return answer({ ok: true, file, card: await cardOf(id, r) });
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

  try {
    if (asked.move === "people") {
      const { contacts, error } = await (await suggestContacts()).json() as { contacts: unknown[]; error?: string };
      return error ? answer({ error: "try_again" }, 502) : answer({ ok: true, people: contacts });
    }
    if (asked.move === "create") return await create(asked);

    const id = String(asked.ref ?? "");
    if (!UUID.test(id)) return bad();
    const r = await getRequestLight(id);
    // Deleted already: what he wanted has happened.
    if (!r) return asked.move === "delete" ? answer({ ok: true }) : answer({ error: "not_found" }, 404);

    switch (asked.move) {
      case "read":
        return answer({ ok: true, card: await cardOf(id, r) });
      case "save":
        return await save(id, r, asked);
      case "mind":
        if (typeof asked.text !== "string" || asked.text.length > YACHT_IN_MIND_MAX) return bad();
        await setYachtInMind(id, asked.text);
        return await whole(id);
      case "nights": {
        const n = asked.nights;
        if (n !== null && !(typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 60)) return bad();
        const done = await actFollowup(id, { action: "wanted-nights", nights: n });
        return done.ok ? await whole(id) : answer({ error: "try_again" }, 502);
      }
      case "delete":
        await deleteRequest(id);
        return answer({ ok: true });
      default:
        return bad();
    }
  } catch {
    return answer({ error: "try_again" }, 502);
  }
}
