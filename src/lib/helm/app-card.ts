// src/lib/helm/app-card.ts
// The card of a request as George's own app shows it: what they asked for, in
// the fields he can correct, and what they looked at, before and after they
// wrote. The same readers as the Helm's own page, put into plain fields.
//
// Never leaves: prices, the supplier's text, proposal_json.

import { day, line, moment } from "@/lib/app-door";
import { getRequestLight, isEmailOnNewsletter } from "@/lib/helm-admin";
import { readAiSource } from "@/lib/helm/ai-source";
import { trailFor } from "@/lib/helm/edition-trail";
import { totalsOf } from "@/lib/helm/edition-trail-build";
import { flagsFor } from "@/lib/helm/fleet-flags";
import { isFlexibleWindow, readPipeline } from "@/lib/helm/pipeline";
import { readVisit, yachtLabel } from "@/lib/helm/visit";
import { readStory } from "@/lib/helm/visit-db";
import { askedNotOnCard, askedYachts } from "@/lib/helm/yacht-asked";
import { readYachtInMind } from "@/lib/helm/yacht-in-mind";

export type Light = NonNullable<Awaited<ReturnType<typeof getRequestLight>>>;

const MAX_SESSIONS = 40;
const MAX_STEPS = 200;
const MAX_VISITS = 40;
const MAX_PAGES = 30;

/** Everything he can correct about a request, by the name the app uses. */
export const TEXTS = {
  first: ["client_name", 200], title: ["client_title", 20], surname: ["client_surname", 200],
  email: ["client_email", 300], phone: ["client_whatsapp", 100], agency: ["central_agency_email", 500],
  occasion: ["occasion", 500], party: ["party_size", 500], area: ["area", 1000], budget: ["budget", 500],
  special: ["special_requests", 8000], brief: ["brief", 20000],
} as const;
export const DAYS = { from: "dates_from", to: "dates_to" } as const;
export const SWITCHES = { family: "client_is_family", noMyba: "no_myba", ghost: "show_ghost_credit" } as const;

export type About = Record<keyof typeof TEXTS, string> & Record<keyof typeof DAYS, string | null> &
  Record<keyof typeof SWITCHES, boolean> & { agent: boolean; combined: boolean };

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The same starting values as the Helm's edit page. */
export function aboutOf(r: Record<string, unknown>): About {
  const texts = Object.fromEntries(Object.entries(TEXTS).map(([k, [column]]) => [k, text(r[column])])) as Record<keyof typeof TEXTS, string>;
  return {
    ...texts,
    title: texts.title || "Mr",
    agent: r.request_type === "travel_agent",
    from: day(r.dates_from),
    to: day(r.dates_to),
    family: !!r.client_is_family,
    noMyba: !!r.no_myba,
    ghost: r.show_ghost_credit !== false,
    combined: r.mode === "combined",
  };
}

/** What they opened on the site before they wrote, when the form carried it. */
function beforeOf(extraction: unknown) {
  const raw = (extraction as { visitor?: unknown } | null)?.visitor;
  if (!raw || typeof raw !== "object") return null;
  const v = raw as { pages?: unknown; yachts?: unknown; yachts_history?: unknown; minutes?: unknown; arrived_from?: unknown };
  const list = (x: unknown) => (Array.isArray(x) ? x : []);
  const pages = list(v.pages).filter((p) => p && typeof p.path === "string").slice(-10)
    .map((p) => ({ path: String(p.path).slice(0, 300), title: line(p.title, 160) }));
  const yachts = Array.from(new Set([...list(v.yachts), ...list(v.yachts_history)].filter((y): y is string => typeof y === "string"))).slice(0, 8);
  if (!pages.length && !yachts.length) return null;
  return {
    yachts, pages,
    minutes: typeof v.minutes === "number" ? Math.round(v.minutes) : null,
    from: line(text(v.arrived_from).replace(/^https?:\/\//, ""), 60),
  };
}

async function visitsOf(r: Light) {
  const visit = readVisit(r.extraction);
  const story = await readStory(visit, r.created_at, r.contact_id);
  if (!story) return null;
  const tags = visit ? Object.entries(visit.attribution).filter(([k]) => k.startsWith("utm_") || k === "ref").map(([, v]) => v).join(", ") : "";
  const back = story.visits.filter((v) => v.after).slice(-1)[0];
  const named = (slug: string) => ({ slug, name: yachtLabel(slug) });
  return {
    certain: story.tie === "certain",
    count: story.count, before: story.before, after: story.after,
    first: moment(story.first), last: moment(story.last), seconds: Math.round(story.seconds),
    source: line(story.source, 120), tags: line(tags, 200), timezone: line(story.timezone, 60),
    yachts: story.yachts.slice(0, 20).map((y) => ({ ...named(y.slug), times: y.times })),
    back: back ? { at: moment(back.start), yachts: back.yachts.slice(0, 10).map(yachtLabel) } : null,
    list: [...story.visits].reverse().slice(0, MAX_VISITS).map((v) => ({
      at: moment(v.start), after: v.after, source: line(v.source, 120), device: line(v.device, 80),
      seconds: Math.round(v.seconds), tabs: v.tabs, acts: v.acts.slice(0, 12), pages: v.pages.slice(0, MAX_PAGES),
    })),
  };
}

/** The Edition, step by step. Never takes the card down. */
async function trailOf(id: string) {
  const trail = await trailFor(id);
  if (!trail || !trail.sessions.length) return null;
  try {
    const totals = totalsOf(trail.sessions, trail.rows);
    return {
      secs: Math.round(totals.activeSecs),
      count: totals.sessions,
      last: moment(trail.sessions[trail.sessions.length - 1].end),
      brochures: totals.brochures,
      actions: totals.actions,
      pages: totals.pages.map((p) => ({ label: p.label, yacht: p.yacht, secs: Math.round(p.secs), visits: p.visits, photos: p.photos })),
      sessions: trail.sessions.slice(-MAX_SESSIONS).reverse().map((s) => ({
        n: s.n, start: moment(s.start), end: moment(s.end), device: line(s.device, 80), place: line(s.place, 120),
        other: s.otherDevice, secs: Math.round(s.activeSecs),
        steps: s.steps.slice(0, MAX_STEPS).map((st) => st.type === "page"
          ? {
              kind: "page", at: moment(st.at), label: st.label, yacht: st.yacht, again: st.again,
              secs: st.secs === null ? null : Math.round(st.secs), atLeast: st.atLeast === true,
              depth: st.depth === null ? null : Math.round(st.depth), photos: st.photos, zooms: st.zooms, notes: st.notes,
            }
          : { kind: st.type, at: moment(st.at), secs: st.type === "away" && st.secs !== null ? Math.round(st.secs) : null }),
      })),
    };
  } catch (e) {
    console.error("[app-card] trail not told", (e as Error).message);
    return null;
  }
}

export async function cardOf(id: string, r: Light) {
  const [visits, trail, newsletter] = await Promise.all([visitsOf(r), trailOf(id), isEmailOnNewsletter(r.client_email)]);
  const extraction = (r.extraction ?? {}) as { yachts?: { name?: string }[]; edition_no?: unknown };
  const yachts = Array.isArray(extraction.yachts) ? extraction.yachts : [];
  const asked = askedNotOnCard(r.extraction, r.brief);
  const source = readAiSource(r.extraction);
  const from = day(r.dates_from), to = day(r.dates_to);
  const nights = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) : null;
  return {
    about: aboutOf(r),
    nights: nights !== null && nights >= 0 ? nights : null,
    window: isFlexibleWindow(nights),
    wanted: readPipeline(r.extraction).wanted_nights ?? null,
    mind: readYachtInMind(r.extraction),
    missing: asked.missing,
    onCard: asked.onCard,
    flags: flagsFor([...askedYachts(r.extraction, r.brief), ...yachts.map((y) => y?.name)]).map((f) => ({ yacht: f.yacht, text: f.text })),
    assistant: source ? { name: source.assistant, arrived: source.where === "referrer" } : null,
    newsletter,
    // The five steps of the Helm's rail are read from these.
    flow: {
      supplier: !!r.supplier_raw,
      yachts: yachts.length,
      edition: !!r.proposal_pdf_path,
      number: Number(extraction.edition_no) >= 1 ? Number(extraction.edition_no) : 1,
      made: moment(r.proposal_generated_at),
      thread: !!r.gmail_thread_id,
    },
    before: beforeOf(r.extraction),
    visits,
    trail,
  };
}
