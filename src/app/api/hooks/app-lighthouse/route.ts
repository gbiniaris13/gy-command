// /api/hooks/app-lighthouse
//
// The Lighthouse, from George's own app, the Command Center (2026-12-29). The
// same code as the Lighthouse's page: lib/aftersales/act.ts for the messages,
// lib/lighthouse-act.ts for the people, lib/lighthouse-papers.ts for papers.
//
//   POST JSON { move, … }:
//     year       the calendar: today, the year ahead, the charters, New Year
//     people     the clients, from the snapshot, at once
//     fresh      the snapshot taken again, then the clients
//     generate   the words of one message. NOTHING is sent
//     send       one message, with the words he read. test: to himself only
//     save       his own words for a message, before its day. NOTHING is sent
//     card       a card as it reaches them, to look at
//     partner    one New Year card of a partner: to himself, out, or back in
//     skip, unskip, problem, resolve, clear_problem, name, mode, auto
//     fill       a birthday, a country, an anniversary, a charter of a client
//     add        a new client, from a passport
//     scan       dates found in his notes: suggestions, nothing is kept
//     keepDate   one of them, after his yes
//     edition    the draft edition of a past client, in The Helm
//   POST the raw bytes of a paper, with the headers
//     x-move: passport | contract   reads the few fields, keeps nothing
//     x-move: keep, x-person, x-doc-name (percent encoded)   the private box
//
// A message leaves only on his Send. The fields are named one by one.

import { NextRequest, type NextResponse } from "next/server";
import { answer, day, line, moment, refusal } from "@/lib/app-door";
import { beginOnce, finishOnce } from "@/lib/app-once";
import { actAfterSales, afterSalesView, type AfterSalesBody } from "@/lib/aftersales/act";
import { CARD_KINDS, cardHtml, designOf, sendCardAs } from "@/lib/aftersales/card";
import { addDays } from "@/lib/aftersales/dates";
import { newYearSettings, partnerTouchId } from "@/lib/aftersales/newyear";
import { TEST_INBOX, updateStateGuarded } from "@/lib/aftersales/store";
import { createSeasonEdition } from "@/lib/helm/season-edition";
import { actLighthouse, lighthouseView, refreshLighthouse } from "@/lib/lighthouse-act";
import { CARD_ART } from "@/lib/lighthouse-card";
import { keepPaper, readContract, readPassport } from "@/lib/lighthouse-papers";
import { createServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180; // the notes and the words are read by the model

const MAX_BODY = 40_000;
const MAX_FILE = Math.floor(3.8 * 1024 * 1024);
const MAX = { subject: 300, body: 12_000, note: 300, reason: 120, first: 40 };
const KINDS: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
const TWICE_MS = 10 * 60_000;

type Asked = Record<string, unknown>;
type Said = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const bad = () => answer({ error: "bad_request" }, 400);
const again = () => answer({ error: "try_again" }, 502);
const no = (why: string, more: Said = {}) => answer({ ok: false, why, ...more });
const isEmail = (v: string) => v.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Runs what the Lighthouse's page runs, and reads its answer. */
async function ran(reply: Promise<Response>): Promise<{ status: number; said: Said }> {
  const r = await reply;
  return { status: r.status, said: (await r.json().catch(() => ({}))) as Said };
}
/** The page's answer, as the app reads it: done, or its own words for why not. */
async function told(reply: Promise<Response>, more: (said: Said) => Said = () => ({})): Promise<NextResponse> {
  const { status, said } = await ran(reply);
  if (status === 200) return answer({ ok: true, ...more(said) });
  return status >= 500 ? again() : no("refused", { say: line(said.error, 300) });
}

/** The page reads a settings row, changes it and writes it back, and takes a
 *  row it could not read for an empty one. So the row is read here first. */
async function readable(key: string): Promise<boolean> {
  const { error } = await createServiceClient().from("settings").select("key").eq("key", key).maybeSingle();
  return !error;
}

// ── The year ───────────────────────────────────────────────────────────────

/** "DOE, JANE MARY" (a passport) reads "Jane Mary Doe", as on the page. */
function nameOf(p: { full_name?: string | null; first_name: string }): string {
  let n = String(p.full_name ?? "").trim();
  if (!n) return p.first_name;
  if (n.includes(",")) {
    const [sur, giv] = n.split(",").map((x) => x.trim());
    n = `${giv} ${sur}`.trim();
  }
  return n.split(/\s+/).map((w) => (/^[IVX]+$/.test(w) ? w : w.split("-").map((x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase()).join("-"))).join(" ");
}

async function year() {
  const cal = await afterSalesView(370);
  const byKey = new Map([...cal.charters, ...cal.lost, ...cal.network].map((c) => [c.key, c]));
  const month = addDays(cal.today, -30), weeks = addDays(cal.today, -21);

  // The New Year cards that leave by themselves on 1 January (newyear.ts).
  const ny = cal.new_year;
  const newYearCard = (t: (typeof cal.touches)[number]) =>
    !!ny && t.kind === "new_year" && t.due === `${ny.year}-01-01` && t.status !== "skipped" && !t.trade_hint && !ny.exclude.includes(t.person.email.toLowerCase());

  const touches = cal.touches.flatMap((t) => {
    const done = t.status === "sent" || t.status === "skipped";
    // What is done stays in sight for thirty days, as on the page.
    if (done && (t.state?.at ?? t.due).slice(0, 10) < month) return [];
    const c = byKey.get(t.charter_key);
    const words = t.state?.body
      ? { subject: t.state.subject ?? "", body: t.state.body }
      : (t as { preview?: { subject: string; body: string } }).preview ?? null;
    return [{
      id: t.id,
      kind: t.kind,
      label: t.kind_el,
      vessel: t.vessel || null,
      name: nameOf(t.person),
      first: t.person.first_name,
      email: t.person.email,
      role: t.person.role,
      due: t.due,
      status: t.status,
      reason: t.reason_el || null,
      network: t.wave === "network",
      trade: !!t.trade_hint,
      lost: c?.lost?.reason_text ? line(c.lost.reason_text.replace(/^\[[a-z]+\]\s*/, ""), 300) : null,
      card: CARD_KINDS.includes(t.kind),
      design: CARD_KINDS.includes(t.kind) ? designOf(t.kind, !t.person.country || t.person.country === "US") : null,
      subject: words?.subject ?? null,
      body: words?.body ?? null,
      written: !done && !!t.state?.body,
      warnings: done ? [] : t.state?.warnings ?? [],
      tested: done ? null : moment(t.state?.test_sent_at),
      at: done ? moment(t.state?.at) : null,
      // Only what he let go himself comes back: not an opt-out.
      back: t.status === "skipped" && !!t.state,
      alone: !done && !!ny?.auto.clients && newYearCard(t),
    }];
  });

  const charters = cal.charters
    .filter((c) => (c.problem.on && !c.problem.resolved_at) || ((c.from ?? c.to) <= cal.today && c.to >= weeks))
    .map((c) => ({
      key: c.key,
      vessel: c.vessel,
      from: day(c.from),
      to: day(c.to),
      people: c.people.map((p) => p.first_name),
      whiteLabel: c.white_label,
      viaAdvisor: c.via_advisor,
      problem: c.problem.on,
      note: c.problem.note || null,
      resolved: moment(c.problem.resolved_at),
      overdue: c.problem.overdue,
    }));

  const lost: Record<string, number> = {};
  for (const l of cal.lost) if (l.lost) lost[l.lost.category] = (lost[l.lost.category] ?? 0) + 1;

  return answer({
    ok: true,
    year: {
      today: cal.today,
      live: cal.mode === "live",
      touches,
      pictures: Object.fromEntries(Object.entries(CARD_ART).map(([k, art]) => [k, art.src])),
      charters,
      noCountry: [...new Set(cal.charters.flatMap((c) => c.people).filter((p) => p.role !== "advisor" && !p.country).map((p) => p.first_name))],
      lost: Object.entries(lost).sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, count })),
      newYear: ny && {
        year: ny.year,
        partnersAuto: !!ny.auto.partners,
        clientsAuto: !!ny.auto.clients,
        clients: cal.touches.filter(newYearCard).length,
        partners: ny.partners.map((p) => ({ key: p.key, group: p.group_el, to: p.to, subject: p.subject, body: p.body, sent: p.status === "sent", out: p.status === "skipped", eyebrow: p.eyebrow ?? null })),
      },
    },
  });
}

// ── The people ─────────────────────────────────────────────────────────────

const WISHED: Record<string, string> = { birthday: "Γενέθλια", anniversary: "Επέτειος", name_day: "Γιορτή", custom: "Ευχή" };

async function people() {
  const d = (await lighthouseView()) as Said;
  const sent = Object.keys((d.sent ?? {}) as Said);
  const rows = (d.people ?? []) as Said[];
  return answer({
    ok: true,
    people: {
      at: moment(d.cached_at) ?? moment(d.generated_at),
      stale: d.stale === true,
      rows: rows.map((p) => ({
        key: String(p.key),
        contact: p.contact_id ? String(p.contact_id) : null,
        name: line(p.name, 200) ?? "",
        email: line(p.email, 200),
        country: line(p.country, 80),
        birthday: day(p.birthday),
        anniversary: day(p.anniversary),
        charter: day(p.charter_date),
        vessel: line(p.charter_vessel, 200),
        from: day(p.travel_from),
        to: day(p.travel_to),
        area: line(line(p.area, 400)?.split(/[.,·]/)[0], 42),
        discussed: ((p.discussed ?? []) as unknown[]).map(String).filter((y) => y !== p.charter_vessel).slice(0, 3),
        status: line(p.helm_status, 40),
        won: !!p.won,
        wished: sent.filter((k) => k.startsWith(`${p.key}:`)).map((k) => {
          const [kind, y] = k.slice(String(p.key).length + 1).split(":");
          return `${WISHED[kind] ?? kind} ${y ?? ""}`.trim();
        }),
      })),
      departures: ((d.departures ?? []) as { date: string; to: string | null; person: { key: string; name: string } }[])
        .map((x) => ({ key: x.person.key, name: x.person.name, date: day(x.date), to: day(x.to) })).filter((x) => x.date),
    },
  });
}

// ── What he does ───────────────────────────────────────────────────────────

const after = (b: AfterSalesBody) => actAfterSales(b, updateStateGuarded);

async function send(asked: Asked): Promise<NextResponse> {
  const id = text(asked.id), subject = text(asked.subject), body = text(asked.body), test = asked.test === true;
  if (!id || id.length > 500 || !subject || !body) return bad();
  if (subject.length > MAX.subject || body.length > MAX.body) return no("too_long");
  // In test mode every send comes to him, and he is told so before he presses.
  if (!test && typeof asked.live !== "boolean") return bad();
  const { data, error } = await createServiceClient().from("settings").select("value").eq("key", "aftersales_state_v1").maybeSingle();
  if (error || !data?.value) return again();
  const state = JSON.parse(String(data.value)) as { mode?: string; touches?: Record<string, { status?: string; subject?: string; body?: string }> };
  const was = state.touches?.[id];
  // It has left already: his first tap did it and the answer was lost.
  if (was?.status === "sent") return was.subject === subject && was.body === body ? answer({ ok: true, already: true }) : no("sent");
  if (!test && (state.mode === "live") !== asked.live) return no("mode");

  const key = `app_lighthouse_send:${id}`, really = !test && asked.live === true;
  if (really) {
    const turn = await beginOnce(key, maxDuration * 1000, asked.again === true);
    if (turn !== true) return no(turn);
  }
  let reply: { status: number; said: Said };
  try {
    reply = await ran(after({ action: "send", id, subject, body, test, ahead: asked.ahead === true }));
  } catch (e) {
    // A clear refusal of Gmail means nothing left. Anything else may have.
    const refused = /^gmail (send )?4\d\d/.test(String((e as Error)?.message ?? ""));
    if (really) await finishOnce(key, !refused);
    return refused || !really ? no("not_sent") : no("unsure");
  }
  if (really) await finishOnce(key);
  // The mode was turned to test in between: it came to him, not to them.
  if (really && reply.status === 200 && reply.said.test === true) return no("mode");
  if (reply.status === 200) return answer({ ok: true, already: false });
  return reply.status >= 500 ? no("not_sent") : no("refused", { say: line(reply.said.error, 300) });
}

/** One card of the partners' list: he looks at it in his inbox, leaves it out, or brings it back. */
async function partner(asked: Asked): Promise<NextResponse> {
  const settings = await newYearSettings(), p = settings?.partners.find((x) => x.key === text(asked.person));
  if (!settings || !p) return no("gone");
  if (asked.test === true) {
    try {
      await sendCardAs({ to: TEST_INBOX, subject: `[ΔΟΚΙΜΗ για ${p.to}] ${p.subject}`, body: p.body, cardKind: "partner_new_year", eyebrow: p.eyebrow });
    } catch {
      return no("not_sent");
    }
    return answer({ ok: true });
  }
  if (typeof asked.on !== "boolean") return bad();
  const id = partnerTouchId(p, settings.year);
  let left = false;
  await updateStateGuarded((s) => {
    const cur = s.touches[id];
    left = cur?.status === "sent";
    if (left) return;
    if (asked.on) delete s.touches[id];
    else s.touches[id] = { status: "skipped", at: new Date().toISOString(), skip_reason: "το παρέλειψες" };
  });
  return left ? no("sent") : answer({ ok: true });
}

async function edition(asked: Asked): Promise<NextResponse> {
  const email = text(asked.email).toLowerCase(), y = Number(asked.year), now = new Date().getUTCFullYear();
  if (!isEmail(email) || !Number.isInteger(y) || y < now || y > now + 1) return bad();
  const key = `app_lighthouse_edition:${y}:${email}`;
  const turn = await beginOnce(key, maxDuration * 1000, asked.again === true);
  if (turn !== true) return no(turn);
  try {
    const made = await createSeasonEdition({ email, year: y, actorEmail: "lighthouse" });
    await finishOnce(key);
    return answer({ ok: true, ref: made.id, yachts: made.yachts });
  } catch (e) {
    await finishOnce(key);
    return no("refused", { say: line((e as Error).message, 300) });
  }
}

async function act(asked: Asked): Promise<NextResponse> {
  const id = text(asked.id), charter = text(asked.charter), person = text(asked.person);
  if (id.length > 500 || charter.length > 200 || person.length > 200) return bad();
  switch (asked.move) {
    case "year": return year();
    case "people": return people();
    case "fresh":
      await refreshLighthouse();
      return people();

    case "generate":
      if (!id) return bad();
      return told(after({ action: "generate", id }), (said) => {
        const g = said.generated as { subject: string; body: string; warnings?: string[]; recent_inbound?: { at: string; snippet: string } | null };
        return { written: { subject: g.subject, body: g.body, warnings: g.warnings ?? [], recent: g.recent_inbound ? { at: day(g.recent_inbound.at), text: line(g.recent_inbound.snippet, 300) } : null } };
      });
    case "send": return send(asked);
    case "partner": return partner(asked);
    case "save": {
      const subject = text(asked.subject), body = text(asked.body);
      if (!id || !subject || !body) return bad();
      if (subject.length > MAX.subject || body.length > MAX.body) return no("too_long");
      return told(after({ action: "save", id, subject, body, ahead: true }));
    }
    case "card": {
      const subject = text(asked.subject), body = text(asked.body), design = text(asked.design);
      if (!subject || !body || !Object.hasOwn(CARD_ART, design)) return bad();
      if (subject.length > MAX.subject || body.length > MAX.body) return no("too_long");
      return answer({ ok: true, html: cardHtml({ subject, body, cardKind: design, eyebrow: text(asked.label).slice(0, 80) || undefined }) });
    }
    case "skip":
      if (!id) return bad();
      return told(after({ action: "skip", id, reason: text(asked.note).slice(0, MAX.reason) || "το παρέλειψες" }));
    case "unskip":
      return id ? told(after({ action: "unskip", id })) : bad();

    case "problem":
    case "resolve":
      if (!charter) return bad();
      return told(after({ action: asked.move, charter_key: charter, note: text(asked.note).slice(0, MAX.note) }));
    case "clear_problem":
      return charter ? told(after({ action: "clear_problem", charter_key: charter })) : bad();

    case "name": {
      const email = text(asked.email), first = text(asked.first);
      if (!isEmail(email) || !first || first.length > MAX.first) return bad();
      return told(after({ action: "name", email, first_name: first }));
    }
    case "mode":
      return typeof asked.on === "boolean" ? told(after({ action: "mode", mode: asked.on ? "live" : "test" })) : bad();
    case "auto":
      if ((asked.group !== "partners" && asked.group !== "clients") || typeof asked.on !== "boolean" || !Number.isInteger(asked.year)) return bad();
      return told(after({ action: "auto", group: asked.group, on: asked.on, year: asked.year as number }));

    case "fill": {
      const f = (asked.fields ?? {}) as Asked, fields: Said = {};
      if (!person || typeof f !== "object" || Array.isArray(f)) return bad();
      for (const k of ["birthday", "anniversary", "charter_from", "charter_to"]) {
        if (f[k] == null || f[k] === "") continue;
        if (!day(f[k])) return bad();
        fields[k] = day(f[k]);
      }
      if (text(f.country)) fields.country = text(f.country).slice(0, 80);
      if (text(f.vessel)) fields.vessel = text(f.vessel).slice(0, 200);
      if (f.won === true) fields.won = true;
      if (!Object.keys(fields).length) return bad();
      if (!(await readable("lighthouse_overrides"))) return again();
      return told(actLighthouse({ action: "apply_document", person_key: person, contact_id: text(asked.contact) || undefined, fields }));
    }

    case "add": {
      const name = text(asked.name), email = text(asked.email), born = day(asked.birthday);
      if (!name || name.length > 120 || (email && !isEmail(email)) || (asked.birthday && !born)) return bad();
      const { data, error } = await createServiceClient().from("settings").select("value").eq("key", "lighthouse_people").maybeSingle();
      if (error) return again();
      // The same person a moment ago: the answer was lost on the way, and he pressed again.
      const list = JSON.parse(String(data?.value || "[]")) as { name: string; date_of_birth: string | null; added_at: string }[];
      if (list.some((x) => x.name === name && (x.date_of_birth ?? null) === born && Date.parse(x.added_at) > Date.now() - TWICE_MS)) return answer({ ok: true });
      const { status, said } = await ran(actLighthouse({ action: "add_person", name, date_of_birth: born, nationality: text(asked.country).slice(0, 60) || null, email: email || null }));
      if (status === 200) return answer({ ok: true });
      if (status === 409) return no("known", { person: line(said.existing_key, 200) });
      return status >= 500 ? again() : no("refused", { say: line(said.error, 300) });
    }

    case "scan":
      return told(actLighthouse({ action: "scan_notes" }), (said) => ({
        scanned: Number(said.scanned) || 0,
        found: ((said.suggestions ?? []) as Said[]).map((x) => ({
          contact: String(x.contact_id), person: String(x.person_key), name: line(x.name, 200) ?? "", kind: line(x.kind, 20) ?? "custom",
          date: line(x.date, 10) ?? "", label: line(x.label, 80), evidence: line(x.evidence, 300),
        })),
      }));

    case "keepDate": {
      const contact = text(asked.contact), date = text(asked.date), kind = text(asked.kind);
      if (!person || !/^(\d{4}-)?\d{2}-\d{2}$/.test(date) || !["birthday", "anniversary", "custom"].includes(kind)) return bad();
      if (kind === "birthday" && contact && day(date)) return told(actLighthouse({ action: "save_person", contact_id: contact, fields: { birthday: date } }));
      if (!(await readable("lighthouse_manual_dates"))) return again();
      return told(actLighthouse({ action: "add_date", person_key: person, kind, date, label: text(asked.label) }));
    }

    case "edition": return edition(asked);
    default: return bad();
  }
}

// ── Papers ─────────────────────────────────────────────────────────────────

/** What the bytes themselves say they are. */
function kindOf(b: Uint8Array): string | null {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}

async function paper(req: NextRequest, move: string): Promise<NextResponse> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE) return no("too_big");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return bad();
  if (bytes.length > MAX_FILE) return no("too_big");
  const mime = kindOf(bytes);
  if (!mime) return no("kind");
  let name = "", person = "";
  try {
    name = decodeURIComponent(req.headers.get("x-doc-name") ?? "").trim().slice(-80);
    person = decodeURIComponent(req.headers.get("x-person") ?? "").trim().slice(0, 120);
  } catch {
    return bad();
  }
  const form = new FormData();
  form.append("file", new File([bytes], name || `document.${KINDS[mime]}`, { type: mime }));
  if (move === "keep") {
    if (!person) return bad();
    form.append("person", person);
    return told(keepPaper(form));
  }
  if (move === "passport") {
    return told(readPassport(form), (said) => {
      const f = (said.fields ?? {}) as Said;
      return { passport: { name: line(f.full_name, 120), birthday: day(f.date_of_birth), country: line(f.nationality, 60) } };
    });
  }
  return told(readContract(form), (said) => {
    const f = (said.fields ?? {}) as Said;
    return { contract: { name: line(f.charterer_name, 200), vessel: line(f.vessel, 200), from: day(f.date_from), to: day(f.date_to) } };
  });
}

export async function POST(req: NextRequest) {
  const refused = await refusal(req.headers);
  if (refused) return refused;

  try {
    const move = req.headers.get("x-move");
    if (move) return ["passport", "contract", "keep"].includes(move) ? await paper(req, move) : bad();
    let asked: Asked;
    try {
      const raw = await req.text();
      const body: unknown = raw.length <= MAX_BODY ? JSON.parse(raw) : null;
      if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
      asked = body as Asked;
    } catch {
      return bad();
    }
    return await act(asked);
  } catch {
    return again();
  }
}
