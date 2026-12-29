// /api/hooks/app-cabin
//
// The Cabin, from George's own app, the Command Center (2026-12-29). The same
// code as the Cabin's pages: lib/cabin-admin.ts, and the website's own back
// office for what the client sees.
//
//   POST JSON { move, … }:
//     list       every cabin (no id)
//     open       one of them, whole: facts, Brief, people, crew, menu, photographs
//     history    what was done on it, newest first
//     chat, say  the conversation with the principal charterer
//     status, concierge, reopen, basics, nearby, brief, guest, guestOut,
//     crew, menu, photos    what he changes. What he saw comes with it: when it
//                is no longer what stands, nothing is written
//     invite, handoff, share, bundle, anchors    letters. Only on his Send
//     preview    a link that shows the Cabin as they see it, for fifteen minutes
//     create     a new one. NOTHING is sent
//     hide       it leaves the list. Nothing is erased
//   POST the raw bytes of a paper or a photograph, with the headers x-move:
//     agreement                  page one of an agreement, read, nothing kept
//     passport, x-order          a passport, into the line of that guest
//     contract | crew | menu | vessel    read into the cabin
//     photo, x-first, x-page, x-caption  one photograph of the yacht
//
// The columns are named one by one. The bank details of an agreement stay here.

import { createHash } from "node:crypto";
import { NextRequest, type NextResponse } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { beginOnce, finishOnce } from "@/lib/app-once";
import {
  createCabin, deleteCabin, getCabin, getCabinGuestsManifest, getCabinMembers, getCabinSections,
  listCabins, refreshBerthNearby, sendInvite, toggleConciergeMode, updateCabin,
} from "@/lib/cabin-admin";
import { mergeGuestRecords } from "@/lib/cabin-guest-merge";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // a paper is read by the model

const ME = "george@georgeyachts.com";
const SITE = () => process.env.CABIN_PUBLIC_URL || "https://georgeyachts.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,2}$/;
const MAX_BODY = 200_000;
const MAX_FILE = Math.floor(3.8 * 1024 * 1024);
const FLOW = ["draft", "invited", "active", "in_voyage", "completed", "archived"];
const SECTIONS = ["arrival", "guests", "health", "itinerary", "life_aboard", "dining", "beverages", "little_things", "children"];
const LETTERS: Record<string, string> = {
  cabin_invite_sent: "invite", concierge_sent_for_review: "handoff", voyage_bundle_sent: "bundle",
  preference_share_sent: "share", memory_anchor_scheduled: "anchors",
};
const TEXTS: Record<string, number> = {
  vessel_name: 200, vessel_make_model: 200, vessel_length: 60, homeport: 200, port_embarkation: 200, port_disembarkation: 200,
  cruising_area: 200, principal_charterer_name: 200, principal_charterer_mobile: 60, captain_name_internal: 200, chef_name_internal: 200,
  hostess_name_internal: 200, central_agent_internal: 200, vessel_owner_internal: 200, myba_contract_number: 80, berth_label: 200,
};
const NUMBERS: Record<string, [number, number]> = {
  vessel_capacity: [0, 200], charter_fee_eur: [0, 100_000_000], apa_eur: [0, 100_000_000], berth_lat: [-90, 90], berth_lng: [-180, 180],
};
const DAYS = ["charter_period_from", "charter_period_to"];
const NEEDED = ["vessel_name", "principal_charterer_name", ...DAYS];
const GUEST: Record<string, number> = {
  full_name: 200, nationality: 80, passport_number: 60, email: 200, mobile: 60, cabin_pairing: 200, shoe_size: 40,
  allergies_dietary: 2000, allergies_severity: 40, emergency_note: 2000,
};
const GUEST_DAYS = ["date_of_birth", "passport_expiry"];
const SEVERE = ["life_threatening", "strong_intolerance", "preference"];

type Row = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bad = () => answer({ error: "bad_request" }, 400);
const again = () => answer({ error: "try_again" }, 502);
const no = (why: string, more: Row = {}) => answer({ ok: false, why, ...more });
const done = (more: Row = {}) => answer({ ok: true, ...more });
const isEmail = (v: string) => v.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);
const mark = (v: unknown) => createHash("sha256").update(JSON.stringify(v ?? null)).digest("hex").slice(0, 16);
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** The same value, whatever the order of its keys. Empty is empty, however it is written. */
function plain(v: unknown): string {
  if (Array.isArray(v)) return v.length ? `[${v.map(plain).join()}]` : "";
  if (isRow(v)) {
    const keys = Object.keys(v).filter((k) => plain(v[k]) !== "").sort();
    return keys.length ? `{${keys.map((k) => `${k}:${plain(v[k])}`).join()}}` : "";
  }
  return v === null || v === undefined ? "" : JSON.stringify(typeof v === "string" ? v.trim() : v).replace(/^""$/, "");
}

// ── The website's own back office ──────────────────────────────────────────

async function site(path: string, init: { json?: Row; form?: FormData; query?: string }, ms = 60_000): Promise<{ status: number; said: Row }> {
  const secret = process.env.CABIN_ADMIN_SECRET;
  if (!secret) throw new Error("no secret");
  const post = init.json || init.form;
  const r = await fetch(`${SITE()}/api/cabin/admin/${path}${init.query ?? ""}`, {
    method: post ? "POST" : "GET",
    headers: { "x-cabin-admin-secret": secret, ...(init.json ? { "content-type": "application/json" } : {}) },
    body: init.json ? JSON.stringify(init.json) : init.form,
    cache: "no-store",
    signal: AbortSignal.timeout(ms),
  });
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Row };
}

/** What the site said about a letter. No answer of its own: nobody knows. */
async function sent(path: string, json: Row, ms?: number): Promise<Row | false> {
  const { said } = await site(path, { json }, ms);
  if (typeof said.ok !== "boolean") throw new TypeError("no answer");
  return said.ok && said;
}

/** A letter: it leaves once, and when nobody knows whether it left, he is told so. */
async function letter(key: string, twice: boolean, work: () => Promise<Row | false>): Promise<NextResponse> {
  const turn = await beginOnce(`app_cabin_${key}`, maxDuration * 1000, twice);
  if (turn !== true) return no(turn);
  try {
    const said = await work();
    await finishOnce(`app_cabin_${key}`);
    return said ? done(said) : no("not_sent");
  } catch (e) {
    // The site answered that it did not leave. Anything else may have left.
    const name = (e as Error)?.name ?? "";
    const lost = name === "TypeError" || name === "TimeoutError" || name === "AbortError";
    await finishOnce(`app_cabin_${key}`, lost);
    return no(lost ? "unsure" : "not_sent");
  }
}

async function log(id: string, action: string, metadata: Row) {
  await createServiceClient().from("cabin_audit_log").insert({ cabin_id: id, actor_email: ME, actor_role: "admin", action, metadata });
}

// ── One cabin, whole ───────────────────────────────────────────────────────

async function pictures(rows: Row[]): Promise<(string | null)[]> {
  const kept = rows.map((p) => (text(p.url) ? null : text(p.path) || null));
  const asked = kept.filter((p): p is string => !!p);
  const signed = new Map<string, string>();
  if (asked.length) {
    const { data } = await createServiceClient().storage.from("cabin-photos").createSignedUrls(asked, 4 * 3600);
    for (const one of data ?? []) if (one.path && one.signedUrl) signed.set(one.path, one.signedUrl);
  }
  return rows.map((p, i) => text(p.url) || (kept[i] ? signed.get(kept[i]!) ?? null : null));
}

/** The menu as the page's own form reads it: courses, or the days of the older kind. */
function menuOf(v: unknown) {
  const m = isRow(v) ? v : {};
  const strings = (x: unknown) => (Array.isArray(x) ? x.filter((d) => d !== null && typeof d !== "object").map(String).map((s) => s.trim()).filter(Boolean) : []);
  const sections = list(m.sections).length
    ? list(m.sections).map((s) => ({ name: text(s.name), dishes: strings(s.dishes) }))
    : list(m.days).map((d) => ({ name: text(d.title) || "Day", dishes: [...text(d.body).split(/\n+/).map((s) => s.trim()).filter(Boolean), ...strings(d.courses)] }));
  return { title: text(m.title), tagline: text(m.tagline), sections };
}

async function open(id: string): Promise<NextResponse> {
  const c = (await getCabin(id)) as Row | null;
  if (!c || c.deleted_at) return no("gone");
  const db = createServiceClient();
  const [sections, members, manifest, letters, unread] = await Promise.all([
    getCabinSections(id),
    getCabinMembers(id) as Promise<Row[]>,
    getCabinGuestsManifest(id) as Promise<Row[]>,
    db.from("cabin_audit_log").select("action, created_at, metadata").eq("cabin_id", id).in("action", Object.keys(LETTERS)).order("created_at", { ascending: false }).limit(60),
    db.from("cabin_chat_messages").select("id").eq("cabin_id", id).eq("sender_role", "charterer").is("read_at_admin", null).limit(100),
  ]);
  const people = mergeGuestRecords(members, manifest, {
    full_name: text(c.principal_charterer_name), email: text(c.principal_charterer_email), mobile: text(c.principal_charterer_mobile),
  });
  const photos = list(c.vessel_photos), crew = list(c.crew_display), urls = await pictures(photos), near = isRow(c.berth_nearby) ? c.berth_nearby : null;
  const place = (v: unknown) => (isRow(v) ? { name: text(v.name), km: num(v.drive_km) ?? num(v.distance_km), minutes: num(v.drive_minutes) } : null);
  const last: Record<string, { at: string | null; to: number | null }> = {};
  for (const l of (letters.data ?? []) as Row[]) {
    const m = isRow(l.metadata) ? l.metadata : {};
    last[LETTERS[String(l.action)]] ??= { at: moment(l.created_at), to: Array.isArray(m.recipients) ? m.recipients.length : num(m.recipients) };
  }
  return done({
    cabin: {
      id,
      status: text(c.status),
      facts: Object.fromEntries([...Object.keys(TEXTS), ...DAYS].map((k) => [k, text(c[k]) || null])),
      numbers: Object.fromEntries(Object.keys(NUMBERS).map((k) => [k, num(c[k])])),
      email: text(c.principal_charterer_email),
      concierge: c.concierge_mode_active === true,
      percent: num(c.brief_completion_percent) ?? 0,
      submitted: moment(c.brief_submitted_at),
      sections: SECTIONS.map((key) => {
        const s = (sections as Row[]).find((x) => x.section_key === key);
        return { key, complete: s?.completed === true, at: moment(s?.last_edited_at), by: line(s?.last_edited_by_email, 200), data: isRow(s?.data) ? s.data : {} };
      }),
      members: members.map((m) => ({
        id: String(m.id), role: text(m.role), name: line(m.display_name, 200), email: text(m.email), seen: moment(m.last_login_at ?? m.last_sign_in_at ?? m.last_seen_at),
        invited: moment(m.invite_sent_at), signs: m.is_brief_admin === true && m.role !== "principal_charterer",
        out: m.brief_participation_opt_out_at ? { note: line(m.brief_participation_opt_out_note, 500) } : null,
      })),
      people: people.map((p) => ({
        name: p.name, role: p.role, email: p.email, mobile: p.mobile, gender: p.gender, born: day(p.date_of_birth), nationality: p.nationality,
        passport: p.passport_number, expires: day(p.passport_expiry), pairing: p.cabin_pairing, shoe: p.shoe_size, allergies: p.allergies_dietary,
        dietary: p.dietary, severity: p.allergies_severity, note: p.emergency_note, minor: p.is_minor, own: p.source === "member_self",
      })),
      manifest: manifest.map((g) => ({
        id: String(g.id), order: num(g.guest_order) ?? 0, minor: g.is_minor === true,
        ...Object.fromEntries([...Object.keys(GUEST), ...GUEST_DAYS].map((k) => [k, text(g[k]) || null])),
      })),
      crew: { mark: mark(c.crew_display), rows: crew.map((p, at) => ({ at, first: text(p.first_name), last: text(p.last_name) || null, role: text(p.role), bio: text(p.bio) })) },
      menu: { mark: mark(c.sample_menu), ...menuOf(c.sample_menu) },
      photos: { mark: mark(c.vessel_photos), rows: photos.map((p, at) => ({ at, url: urls[at], caption: text(p.caption), credit: text(p.credit), linked: !!text(p.url) })) },
      brochure: isRow(c.vessel_brochure) && plain(c.vessel_brochure) !== "",
      near: near && {
        at: moment(c.berth_nearby_fetched_at),
        airport: place(near.airport), helipad: place(near.helipad), hospital: place(near.hospital), pharmacy: place(near.pharmacy),
        atms: list(near.atms).map(place),
      },
      nearMissed: !!text(c.berth_nearby_error),
      letters: last,
      unread: unread.data?.length ?? 0,
    },
  });
}

// ── What he changes ────────────────────────────────────────────────────────

/** The fields of the form, checked one by one. null: something is not as it should be. */
function facts(fields: unknown): Row | null {
  if (!isRow(fields)) return null;
  const patch: Row = {};
  for (const [k, v] of Object.entries(fields)) {
    if (Object.hasOwn(TEXTS, k)) {
      if (v !== null && typeof v !== "string") return null;
      if (text(v).length > TEXTS[k]) return null;
      patch[k] = text(v) || null;
    } else if (DAYS.includes(k)) {
      if (!day(v)) return null;
      patch[k] = day(v);
    } else if (Object.hasOwn(NUMBERS, k)) {
      if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < NUMBERS[k][0] || v > NUMBERS[k][1])) return null;
      patch[k] = k === "vessel_capacity" && v !== null ? Math.round(v as number) : v;
    } else return null;
    if (NEEDED.includes(k) && !patch[k]) return null;
  }
  return Object.keys(patch).length ? patch : null;
}

/** What he had in front of him still stands, or it is already what he wants. */
const stands = (now: Row, was: unknown, patch: Row) =>
  isRow(was) && Object.keys(patch).every((k) => plain(now[k]) === plain(was[k]) || plain(now[k]) === plain(patch[k]));

async function basics(id: string, asked: Row): Promise<NextResponse> {
  const patch = facts(asked.fields);
  if (!patch) return bad();
  const now = (await getCabin(id)) as Row | null;
  if (!now) return no("gone");
  if (!stands(now, asked.was, patch)) return no("changed");
  if (String(patch.charter_period_to ?? now.charter_period_to) < String(patch.charter_period_from ?? now.charter_period_from)) return bad();
  // The berth by itself: what lies near it is asked for after, by the app, and not twice at once.
  const berth = Object.fromEntries(Object.entries(patch).filter(([k]) => k === "berth_lat" || k === "berth_lng"));
  const rest = Object.fromEntries(Object.entries(patch).filter(([k]) => !(k in berth)));
  if (Object.keys(rest).length) await updateCabin(id, rest, ME);
  if (Object.keys(berth).length) {
    const { error } = await createServiceClient().from("cabins").update(berth).eq("id", id);
    if (error) return again();
    await log(id, "cabin_updated", { keys: Object.keys(berth) });
  }
  return open(id);
}

async function brief(id: string, asked: Row): Promise<NextResponse> {
  const section = text(asked.section), changes = list(asked.changes);
  if (!SECTIONS.includes(section) || !changes.length || changes.length > 200) return bad();
  if (changes.some((c) => !PATH.test(text(c.path)))) return bad();
  const now = (await getCabinSections(id) as Row[]).find((s) => s.section_key === section);
  const data = structuredClone(isRow(now?.data) ? now.data : {}) as Row;
  for (const c of changes) {
    const steps = text(c.path).split("."), leaf = steps.pop()!;
    let at = data;
    for (const s of steps) at = (isRow(at[s]) ? at[s] : (at[s] = {})) as Row;
    // They wrote in it while he was writing: neither is lost, he looks again.
    if (plain(at[leaf]) !== plain(c.was) && plain(at[leaf]) !== plain(c.value)) return no("changed");
    if (c.value === null || c.value === undefined || plain(c.value) === "") delete at[leaf];
    else at[leaf] = c.value;
  }
  const { status, said } = await site("brief", { json: { cabin_id: id, section_key: section, data, actor_email: ME } });
  if (status === 400) return no("refused");
  return status === 200 && said.ok === true ? open(id) : again();
}

async function guest(id: string, asked: Row): Promise<NextResponse> {
  const f = asked.fields, row = text(asked.guest);
  if (!isRow(f) || (row && !UUID.test(row))) return bad();
  const patch: Row = {};
  for (const [k, v] of Object.entries(f)) {
    if (k === "is_minor") {
      if (typeof v !== "boolean") return bad();
      patch[k] = v;
    } else if (GUEST_DAYS.includes(k)) {
      if (v !== null && !day(v)) return bad();
      patch[k] = v === null ? null : day(v);
    } else if (Object.hasOwn(GUEST, k)) {
      if (v !== null && (typeof v !== "string" || v.trim().length > GUEST[k])) return bad();
      patch[k] = text(v) || null;
    } else return bad();
  }
  if (patch.allergies_severity && !SEVERE.includes(String(patch.allergies_severity))) return bad();
  if (!Object.keys(patch).length || ("full_name" in patch && !patch.full_name)) return bad();
  const rows = (await getCabinGuestsManifest(id)) as Row[], db = createServiceClient();
  if (row) {
    const now = rows.find((g) => g.id === row);
    if (!now) return no("guest_gone");
    if (!stands(now, asked.was, patch)) return no("changed");
    const { error } = await db.from("cabin_guests_manifest").update(patch).eq("id", row).eq("cabin_id", id);
    if (error) return again();
  } else {
    if (!patch.full_name) return bad();
    // His first tap added them and the answer was lost on the way.
    if (rows.some((g) => Object.keys(patch).every((k) => plain(g[k]) === plain(patch[k])))) return open(id);
    const order = rows.reduce((top, g) => Math.max(top, num(g.guest_order) ?? 0), 0) + 1;
    const { error } = await db.from("cabin_guests_manifest").insert({ cabin_id: id, guest_order: order, is_minor: false, ...patch });
    if (error) return again();
  }
  await log(id, "guest_manifest_replaced", { count: rows.length + (row ? 0 : 1) });
  return open(id);
}

async function guestOut(id: string, asked: Row): Promise<NextResponse> {
  const row = text(asked.guest);
  if (!UUID.test(row)) return bad();
  const rows = (await getCabinGuestsManifest(id)) as Row[];
  if (!rows.some((g) => g.id === row)) return open(id);
  const { error } = await createServiceClient().from("cabin_guests_manifest").delete().eq("id", row).eq("cabin_id", id);
  if (error) return again();
  await log(id, rows.length === 1 ? "guest_manifest_cleared" : "guest_manifest_replaced", { count: rows.length - 1 });
  return open(id);
}

/** Crew, menu and photographs: a row keeps everything it had, under what he wrote. */
async function content(id: string, asked: Row): Promise<NextResponse> {
  const column = { crew: "crew_display", menu: "sample_menu", photos: "vessel_photos" }[String(asked.move)]!;
  const now = (await getCabin(id)) as Row | null;
  if (!now) return no("gone");
  let next: unknown;
  if (asked.move === "menu") {
    const m = asked.menu, sections = isRow(m) ? list(m.sections) : [];
    if (!isRow(m) || sections.length > 60 || plain(m).length > 60_000) return bad();
    const kept = isRow(now.sample_menu) ? { ...now.sample_menu } : {};
    delete (kept as Row).days;
    next = {
      ...kept,
      title: text(m.title) || null,
      tagline: text(m.tagline) || null,
      sections: sections.map((s) => ({ name: text(s.name), dishes: (Array.isArray(s.dishes) ? s.dishes : []).map(text).filter(Boolean) })).filter((s) => s.name || s.dishes.length),
    };
  } else {
    if (!Array.isArray(asked.rows) || asked.rows.length > 60) return bad();
    const old = list(now[column]), out: Row[] = [];
    for (const r of list(asked.rows)) {
      const from = r.at === null || r.at === undefined ? {} : Number.isInteger(r.at) ? old[r.at as number] : null;
      if (!from) return no("changed");
      if (asked.move === "crew") {
        const first = text(r.first).slice(0, 100), role = text(r.role).slice(0, 100), bio = text(r.bio).slice(0, 6000);
        if (first || role || bio) out.push({ ...from, first_name: first, role, bio });
      } else {
        const url = text(r.url);
        if (r.at === null || r.at === undefined) { if (!/^https:\/\/[^\s]{4,2000}$/.test(url)) return bad(); }
        out.push({ ...from, ...(r.at === null || r.at === undefined ? { url } : {}), caption: text(r.caption).slice(0, 300) || null, credit: text(r.credit).slice(0, 200) || null });
      }
    }
    next = out;
  }
  if (plain(next) === plain(now[column])) return open(id);
  if (mark(now[column]) !== text(asked.mark)) return no("changed");
  const { error } = await createServiceClient().from("cabins").update({ [column]: next }).eq("id", id);
  if (error) return again();
  await log(id, "cabin_updated", { keys: [column], area: "client_content" });
  return open(id);
}

async function create(asked: Row): Promise<NextResponse> {
  const email = text(asked.email).toLowerCase(), patch = facts(asked.fields);
  if (!isEmail(email) || !patch || NEEDED.some((k) => !patch[k])) return bad();
  if (String(patch.charter_period_to) < String(patch.charter_period_from) || "berth_lat" in patch || "berth_lng" in patch || "berth_label" in patch) return bad();
  const crew = list(asked.crew).map((p) => ({ first_name: text(p.first).slice(0, 100), role: text(p.role).slice(0, 100), bio: text(p.bio).slice(0, 6000) })).filter((p) => p.first_name);
  const same = (await listCabins()).find((c) => c.principal_charterer_email === email && c.charter_period_from === patch.charter_period_from && c.vessel_name === patch.vessel_name);
  // It is there already: his first tap made it, or he made it in the browser.
  if (same) return done({ made: same.id, already: true });
  const input = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null));
  const key = `new:${email}:${patch.charter_period_from}`;
  const turn = await beginOnce(`app_cabin_${key}`, maxDuration * 1000, true);
  if (turn !== true) return no(turn);
  try {
    const cabin = await createCabin({ ...(input as { vessel_name: string; charter_period_from: string; charter_period_to: string; principal_charterer_name: string }), principal_charterer_email: email, ...(crew.length ? { crew_display: crew } : {}), actorEmail: ME });
    return done({ made: cabin.id });
  } finally {
    await finishOnce(`app_cabin_${key}`);
  }
}

// ── The door ───────────────────────────────────────────────────────────────

async function act(asked: Row): Promise<NextResponse> {
  if (asked.move === "list") {
    // The messages nobody here has read yet, by charter. When they cannot be counted, the list says so with null.
    const [rows, waiting] = await Promise.all([
      listCabins(),
      createServiceClient().from("cabin_chat_messages").select("cabin_id").eq("sender_role", "charterer").is("read_at_admin", null).limit(2000),
    ]);
    const unread = new Map<string, number>();
    for (const m of (waiting.data ?? []) as Row[]) unread.set(String(m.cabin_id), (unread.get(String(m.cabin_id)) ?? 0) + 1);
    return done({
      cabins: rows.filter((c) => !(c as { deleted_at?: string }).deleted_at).map((c) => ({
        id: c.id, status: c.status, vessel: c.vessel_name, from: day(c.charter_period_from), to: day(c.charter_period_to), name: c.principal_charterer_name,
        email: c.principal_charterer_email, percent: num(c.brief_completion_percent) ?? 0, submitted: moment(c.brief_submitted_at), concierge: c.concierge_mode_active === true, members: num(c.members_count) ?? 0,
        unread: waiting.error ? null : Math.min(unread.get(String(c.id)) ?? 0, 100),
      })),
    });
  }
  if (asked.move === "create") return create(asked);

  const id = text(asked.id), twice = asked.again === true;
  if (!UUID.test(id)) return bad();
  switch (asked.move) {
    case "open": return open(id);
    case "history": {
      const { data, error } = await createServiceClient().from("cabin_audit_log").select("id, action, actor_email, actor_role, target_section, metadata, created_at").eq("cabin_id", id).order("created_at", { ascending: false }).limit(500);
      if (error) return again();
      return done({
        history: ((data ?? []) as Row[]).map((r) => {
          const m = isRow(r.metadata) ? r.metadata : {};
          return { id: String(r.id), at: moment(r.created_at), what: text(r.action), who: line(r.actor_email, 200), role: line(r.actor_role, 40), section: line(r.target_section, 40), keys: Array.isArray(m.keys) ? m.keys.map(String).slice(0, 30) : [] };
        }),
      });
    }

    case "chat": {
      // Reading it marks it read, as on the page.
      const { status, said } = await site("chat", { query: `?cabin_id=${id}` });
      if (status !== 200) return again();
      return done({ chat: list(said.messages).map((m) => ({ id: String(m.id), mine: m.sender_role === "admin", text: String(m.body ?? ""), at: moment(m.created_at), read: moment(m.read_at_charterer) })) });
    }
    case "say": {
      const body = text(asked.body);
      if (!body || body.length > 8000) return bad();
      const before = await site("chat", { query: `?cabin_id=${id}` });
      if (before.status !== 200) return again();
      const mine = list(before.said.messages).filter((m) => m.sender_role === "admin").pop();
      const twin = !!mine && plain(mine.body) === plain(body.replace(/[ \t]+/g, " ")) && Date.now() - Date.parse(String(mine.created_at)) < 5 * 60_000;
      if (!twin) {
        const { status, said } = await site("chat", { json: { cabin_id: id, body, actor_email: ME } });
        if (status !== 200 || said.ok !== true) return again();
      }
      return act({ move: "chat", id });
    }

    case "status": {
      const to = FLOW.indexOf(text(asked.to)), now = (await getCabin(id)) as Row | null;
      if (to < 0) return bad();
      if (!now) return no("gone");
      const from = FLOW.indexOf(text(now.status));
      if (from === to) return open(id);
      if (text(now.status) !== text(asked.was)) return no("changed");
      if (from >= 0 && Math.abs(from - to) !== 1) return bad();
      await updateCabin(id, { status: FLOW[to] }, ME);
      // The letters of the year are asked for on the way out, and this must not close before they are.
      if (FLOW[to] === "completed") await new Promise((r) => setTimeout(r, 6000));
      return open(id);
    }
    case "concierge":
      if (typeof asked.on !== "boolean") return bad();
      await toggleConciergeMode(id, asked.on, ME);
      return open(id);
    case "reopen": {
      const { status, said } = await site("reopen-brief", { json: { cabin_id: id, actor_email: ME } });
      return status === 200 && said.ok === true ? open(id) : again();
    }
    case "basics": return basics(id, asked);
    case "nearby": {
      const now = (await getCabin(id)) as Row | null, lat = num(now?.berth_lat), lng = num(now?.berth_lng);
      if (lat === null || lng === null) return no("no_berth");
      await refreshBerthNearby(id, lat, lng);
      return open(id);
    }
    case "brief": return brief(id, asked);
    case "guest": return guest(id, asked);
    case "guestOut": return guestOut(id, asked);
    case "crew":
    case "menu":
    case "photos": return content(id, asked);

    case "invite": return letter(`invite:${id}`, twice, async () => { await sendInvite(id, ME); return {}; });
    case "handoff": return letter(`handoff:${id}`, twice, async () => (await sent("send-handoff", { cabin_id: id })) && {});
    case "share": {
      const to = list(asked.to).map((r) => ({ email: text(r.email).toLowerCase(), name: text(r.name).slice(0, 120) })), note = text(asked.note);
      if (!to.length || to.length > 20 || to.some((r) => !isEmail(r.email)) || note.length > 2000) return bad();
      return letter(`share:${id}:${mark(to)}`, twice, async () => {
        const said = await sent("send-preference-share", { cabin_id: id, recipients: to, custom_message: note, created_by_email: ME });
        return said && { sent: list(said.results).map((r) => ({ email: text(r.email), left: r.ok === true })), link: line(said.share_url, 500) };
      });
    }
    case "bundle": {
      const test = asked.test === true;
      return letter(`bundle:${test ? "me:" : ""}${id}`, twice || test, async () => {
        const said = await sent("voyage-bundle", { cabin_id: id, only_to: test ? ME : null }, 110_000);
        return said && { sent: list(said.results).map((r) => ({ email: text(r.email), left: r.ok === true })) };
      });
    }
    case "anchors":
      return letter(`anchors:${id}`, twice, async () => {
        const said = await sent("schedule-anchors", { cabin_id: id });
        return said && { count: isRow(said.anchors) ? num(said.anchors.scheduled) : null };
      });
    case "preview": {
      const member = text(asked.member);
      if (member && !UUID.test(member)) return bad();
      const { status, said } = await site("start-preview", { json: { cabin_id: id, admin_email: ME, ...(member ? { as_member_id: member } : {}) } });
      const url = text(said.url);
      return status === 200 && url.startsWith(`${SITE()}/`) ? done({ link: url }) : again();
    }
    case "hide": {
      const now = (await getCabin(id)) as Row | null;
      if (!now || now.deleted_at) return done();
      if (text(asked.vessel) !== text(now.vessel_name)) return no("changed");
      await deleteCabin(id, ME, "soft");
      return done();
    }
    default: return bad();
  }
}

async function paper(req: NextRequest, move: string): Promise<NextResponse> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const bytes = await req.arrayBuffer();
  if (!bytes.byteLength) return bad();
  if (bytes.byteLength > MAX_FILE) return no("too_big");
  const head = Buffer.from(bytes.slice(0, 8)), pdf = head.toString("latin1", 0, 5) === "%PDF-", jpg = head[0] === 0xff && head[1] === 0xd8, png = head[1] === 0x50 && head[2] === 0x4e;
  const real = pdf ? "application/pdf" : jpg ? "image/jpeg" : png ? "image/png" : null;
  if (!real || real !== type || (move === "photo" && pdf) || (!["photo", "passport"].includes(move) && !pdf)) return no("kind");
  const file = new File([bytes], `paper.${pdf ? "pdf" : jpg ? "jpg" : "png"}`, { type: real });
  const form = new FormData();

  if (move === "agreement") {
    form.append("file", file);
    const { status, said } = await site("extract-myba-preview", { form }, 110_000);
    const e = (isRow(said.extracted) ? said.extracted : said) as Row;
    if (status !== 200 || !isRow(e.safe)) return no("unread");
    const s = e.safe, i = isRow(e.internal) ? e.internal : {};
    return done({
      agreement: {
        vessel_name: line(s.vessel_name, 200), vessel_make_model: line(s.vessel_make_model, 200), vessel_length: line(s.vessel_length, 60),
        vessel_capacity: num(s.max_guests_sleeping) ?? num(s.max_guests_cruising), homeport: line(s.port_embarkation, 200) ?? line(s.homeport, 200),
        charter_period_from: day(s.charter_period_from), charter_period_to: day(s.charter_period_to), port_embarkation: line(s.port_embarkation, 200),
        port_disembarkation: line(s.port_disembarkation, 200), cruising_area: line(s.cruising_area, 200), principal_charterer_name: line(s.principal_charterer_name, 200),
        myba_contract_number: line(i.contract_number, 80), charter_fee_eur: num(i.charter_fee_eur), apa_eur: num(i.apa_eur),
      },
    });
  }

  const id = text(req.headers.get("x-cabin"));
  if (!UUID.test(id)) return bad();
  form.append("cabin_id", id);
  if (move === "photo") {
    form.append("photo", file);
    form.append("captions[]", decodeURIComponent(req.headers.get("x-caption") ?? "").slice(0, 300));
    form.append("pages[]", String(num(req.headers.get("x-page")) ?? ""));
    form.append("replace_existing", String(req.headers.get("x-first") === "true"));
    const { status, said } = await site("brochure-photos", { form });
    return status === 200 && said.ok === true ? open(id) : again();
  }
  form.append("file", file);
  if (move === "passport") {
    const order = num(req.headers.get("x-order"));
    if (!order || !Number.isInteger(order) || order < 1 || order > 60) return bad();
    form.append("guest_order", String(order));
  } else form.append("kind", move);
  const { status, said } = await site(move === "passport" ? "extract-passport" : "extract-brochure", { form }, 110_000);
  if (status === 503) return no("ai_off");
  return status === 200 && said.ok === true ? open(id) : no("unread");
}

const PAPERS = ["agreement", "passport", "contract", "crew", "menu", "vessel", "photo"];

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;
  try {
    const move = req.headers.get("x-move");
    if (move) return PAPERS.includes(move) ? await paper(req, move) : bad();
    const body = await req.text();
    if (body.length > MAX_BODY) return bad();
    let asked: unknown;
    try { asked = JSON.parse(body); } catch { return bad(); }
    return isRow(asked) ? await act(asked) : bad();
  } catch (e) {
    console.error("[app-cabin]", (e as Error)?.name ?? "error");
    return again();
  }
}
