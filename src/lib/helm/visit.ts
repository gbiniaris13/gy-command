// src/lib/helm/visit.ts
// 2026-12-03 (George): the visit behind a request. The site sends the random id
// of the browser with the form (only when the visitor's choice allows it), the
// same id its own tracker writes on every session. Same id, same browser: that
// is the only tie there is. Never a guess from device, city or language.
//
// Lives at extraction.visit (no migration). INTERNAL: nothing here is part of
// the brief, so no draft, no proposal, no Edition and no supplier email is
// written from it. Pure: no database in this file.

export type Visit = {
  visitor_id: string | null;
  session_id: string | null;
  timezone: string | null;
  attribution: Record<string, string>;
  landing_page: string | null;
  submitted_on: string | null;
  captured_at: string;
};

const TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid", "msclkid", "li_fat_id", "ref"];
const text = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
const path = (v: unknown) => { const p = text(v, 200); return p.startsWith("/") ? p : null; };

export function isVisitorId(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9-]{16,64}$/.test(v);
}

/** What a form sent, type-checked and clipped. null when it says nothing. */
export function cleanVisit(vc: unknown, now = Date.now()): Visit | null {
  if (!vc || typeof vc !== "object") return null;
  const o = vc as Record<string, unknown>;
  const attribution: Record<string, string> = {};
  if (o.attribution && typeof o.attribution === "object") {
    for (const k of TAGS) {
      const v = text((o.attribution as Record<string, unknown>)[k], 120);
      if (v) attribution[k] = v;
    }
  }
  const session = text(o.session_id, 40);
  const tz = text(o.timezone, 60);
  const visit: Visit = {
    visitor_id: isVisitorId(o.visitor_id) ? o.visitor_id : null,
    session_id: /^[a-z0-9]{6,40}$/i.test(session) ? session : null,
    timezone: /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(tz) ? tz : null,
    attribution,
    landing_page: path(o.landing_page),
    submitted_on: path(o.submitted_on),
    captured_at: new Date(now).toISOString(),
  };
  return visit.visitor_id || visit.session_id || visit.landing_page || visit.submitted_on || Object.keys(attribution).length ? visit : null;
}

export function readVisit(extraction: unknown): Visit | null {
  const v = extraction && typeof extraction === "object" ? (extraction as { visit?: unknown }).visit : null;
  if (!v || typeof v !== "object") return null;
  const at = Date.parse(String((v as { captured_at?: unknown }).captured_at ?? ""));
  return cleanVisit(v, Number.isFinite(at) ? at : 0);
}

export type SessionRow = {
  session_id?: string | null; started_at: string; ended_at?: string | null; pages_visited?: unknown; yachts_viewed?: unknown;
  time_on_site?: number | null; active_seconds?: number | null; referrer?: string | null; utm_source?: string | null;
  device_type?: string | null; browser?: string | null; country?: string | null; city?: string | null; timezone?: string | null;
  ip_company?: string | null; ip_asn_name?: string | null; last_cta?: string | null; cost_calc_used?: boolean | null; compare_used?: boolean | null;
  yacht_finder_used?: boolean | null; pricing_calendar_used?: boolean | null; contact_id?: string | null;
};

const GAP_MS = 30 * 60 * 1000;
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const uniq = <T,>(a: T[]) => Array.from(new Set(a));

export type OneVisit = { start: string; end: string; seconds: number; pages: string[]; yachts: string[]; source: string; device: string; after: boolean; tabs: number; acts: string[] };
export type VisitStory = {
  first: string; last: string; count: number; before: number; after: number; seconds: number; source: string;
  yachts: { slug: string; times: number }[]; timezone: string | null; devices: string[]; visits: OneVisit[];
};

/** Rows of one browser, told as visits. Tabs opened within half an hour of each
 *  other are one visit. `askedAt` splits before and after the request. */
export function tellVisits(rows: SessionRow[], askedAt: string | null): VisitStory | null {
  const sorted = rows.filter((r) => Number.isFinite(Date.parse(r.started_at))).sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
  if (!sorted.length) return null;
  const asked = askedAt ? Date.parse(askedAt) : NaN;
  const groups: { start: number; end: number; rows: SessionRow[] }[] = [];
  for (const r of sorted) {
    const t = Date.parse(r.started_at);
    const end = Math.max(t, Date.parse(r.ended_at ?? "") || 0);
    const g = groups[groups.length - 1];
    if (g && t - g.end <= GAP_MS) { g.rows.push(r); g.end = Math.max(g.end, end); } else groups.push({ start: t, end, rows: [r] });
  }
  const visits: OneVisit[] = groups.map((g) => {
    const pages = uniq(g.rows.flatMap((r) => list(r.pages_visited).filter((p): p is string => typeof p === "string")));
    const acts = [
      ...uniq(g.rows.map((r) => r.last_cta ?? "").filter(Boolean)).map((c) => ({ whatsapp: "tapped WhatsApp", phone_call: "tapped the phone", email_click: "tapped the email", brief_george: "opened the form" }[c] ?? "")).filter(Boolean),
      g.rows.some((r) => r.cost_calc_used) ? "used the cost calculator" : "",
      g.rows.some((r) => r.compare_used) ? "compared yachts" : "",
      g.rows.some((r) => r.pricing_calendar_used) ? "read the price calendar" : "",
      g.rows.some((r) => r.yacht_finder_used) ? "used the yacht finder" : "",
    ].filter(Boolean);
    return {
      start: new Date(g.start).toISOString(), end: new Date(g.end).toISOString(),
      // Two tabs side by side are not twice the time: the longest one counts.
      seconds: Math.max(0, ...g.rows.map((r) => r.active_seconds ?? r.time_on_site ?? 0)),
      pages, yachts: uniq(pages.map((p) => p.match(/^\/yachts\/([a-z0-9-]+)/i)?.[1]?.toLowerCase()).filter((x): x is string => !!x)),
      source: g.rows[0].utm_source || g.rows[0].referrer || "Direct / Bookmark",
      device: [g.rows[0].device_type, g.rows[0].browser].filter(Boolean).join(", "),
      after: Number.isFinite(asked) && g.start > asked, tabs: g.rows.length, acts,
    };
  });
  const n = new Map<string, number>();
  for (const v of visits) for (const y of v.yachts) n.set(y, (n.get(y) ?? 0) + 1);
  return {
    first: visits[0].start, last: new Date(Math.max(...groups.map((g) => g.end))).toISOString(),
    count: visits.length, before: visits.filter((v) => !v.after).length, after: visits.filter((v) => v.after).length,
    seconds: visits.reduce((a, v) => a + v.seconds, 0), source: visits[0].source,
    yachts: [...n.entries()].sort((a, b) => b[1] - a[1]).map(([slug, times]) => ({ slug, times })),
    timezone: [...sorted].reverse().find((r) => r.timezone && !/akamai|cloudflare|fastly/i.test(`${r.ip_company ?? ""} ${r.ip_asn_name ?? ""}`))?.timezone ?? null,
    devices: uniq(visits.map((v) => v.device).filter(Boolean)), visits,
  };
}

export const yachtLabel = (slug: string) => slug.replace(/-/g, " ").trim().toUpperCase();
export const minutes = (s: number) => (s < 60 ? `${Math.round(s)} sec` : `${Math.round(s / 60)} min`);

/** The same story in one Greek line, for George's Telegram and morning email. */
export function storyEl(s: VisitStory): string {
  const day = (iso: string) => new Intl.DateTimeFormat("el-GR", { timeZone: "Europe/Athens", day: "numeric", month: "numeric" }).format(Date.parse(iso));
  const y = s.yachts.slice(0, 4).map((x) => `${yachtLabel(x.slug)}${x.times > 1 ? ` ×${x.times}` : ""}`).join(", ");
  return [s.count === 1 ? "Πρώτη επίσκεψη" : `${s.count} επισκέψεις, πρώτη ${day(s.first)}`, `από ${s.source}`, y ? `είδε ${y}` : "", s.seconds >= 30 ? `συνολικά ${s.seconds < 60 ? "κάτω από 1" : Math.round(s.seconds / 60)} λεπτά` : ""].filter(Boolean).join(" · ");
}
