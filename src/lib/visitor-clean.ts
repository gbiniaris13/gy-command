// src/lib/visitor-clean.ts
// 2026-12-03 (George, visitor brief phase A): the Visitors page counted every
// machine that touched the site. The person-or-machine rule is NOT written
// again here, it is the Logbook's own (which is the website's, line for line,
// with a daily parity check). This file only applies it and names one more
// thing: iCloud Private Relay, where the city belongs to Apple's partner and
// not to the visitor. Display only; no rule and no Logbook number changes.

import { automatedVisitorIds, isOwnVisit, machineReason } from "./logbookClean";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

/** The columns the rule needs, and nothing heavier. */
export const RULE_COLUMNS =
  "session_id,visitor_id,started_at,country,os,browser,referrer,referrer_url,pages_visited,time_on_site,active_seconds,ip_company,ip_is_hosting,ip_is_tor,webdriver,webgl_renderer,mouse_samples,is_hot_lead,lead_captured,cta_clicks,scroll_deep,copy_events";

/** The columns the feed shows, plus the rule's. Explicit, so a page that
 *  refreshes every 30 seconds does not pull the whole 88 column row. */
export const FEED_COLUMNS = Array.from(new Set((
  "id,contact_id,region,city,postal,timezone,device_type,device_tier,os_version,browser_version,locale,ip_asn,ip_asn_name,ip_is_vpn,utm_source,utm_medium,utm_campaign,utm_content,gclid,fbclid,li_fat_id,yachts_viewed,premium_yacht_views,hidden_seconds,last_cta,print_events,compare_used,cost_calc_used,yacht_finder_used,pricing_calendar_used,hot_score,is_return_visitor,ended_at," + RULE_COLUMNS
).split(","))).join(",");

const RELAY_NETWORK = /akamai|cloudflare|fastly/i;

/** Safari arriving from the three networks that carry Private Relay. The rule
 *  already treats these as people; here the page says so. */
export function isPrivateRelay(s: Row): boolean {
  return RELAY_NETWORK.test(`${s.ip_company ?? ""} ${s.ip_asn_name ?? ""}`) && /safari/i.test(String(s.browser ?? ""));
}

export type Kind = "person" | "machine" | "own";
export function kindOf(s: Row, automated: Set<string>): Kind {
  if (isOwnVisit(s)) return "own";
  if (machineReason(s) || automated.has(s.visitor_id || s.session_id)) return "machine";
  return "person";
}

export type CleanStats = { today: number; week: number; hot: number; captured: number; machinesToday: number; machinesWeek: number };

/** Different people today and this week. `rows` = the last ten days, so the
 *  "comes back and never acts" rule sees the same span as the Logbook. */
export function cleanStats(rows: Row[], todayStart: string, weekStart: string): { stats: CleanStats; automated: string[] } {
  const automated = automatedVisitorIds(rows);
  const t0 = Date.parse(todayStart);
  const w0 = Date.parse(weekStart);
  const today = new Set<string>(); const week = new Set<string>(); const hot = new Set<string>(); const captured = new Set<string>();
  let machinesToday = 0; let machinesWeek = 0;
  for (const s of rows) {
    const t = Date.parse(s.started_at);
    if (!(t >= w0)) continue;
    const id = s.visitor_id || s.session_id;
    const kind = kindOf(s, automated);
    if (kind === "machine") { machinesWeek += 1; if (t >= t0) machinesToday += 1; continue; }
    if (kind === "own") continue;
    week.add(id);
    if (t >= t0) today.add(id);
    if (s.is_hot_lead === true) hot.add(id);
    if (s.lead_captured === true) captured.add(id);
  }
  return { stats: { today: today.size, week: week.size, hot: hot.size, captured: captured.size, machinesToday, machinesWeek }, automated: [...automated] };
}

/** Midnight in Athens, `daysBack` days ago, as an ISO instant. */
export function athensMidnight(nowMs: number, daysBack = 0): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Athens" }).format(new Date(nowMs));
  const noon = Date.parse(`${day}T12:00:00Z`) - daysBack * 86400000;
  const target = new Date(noon).toISOString().slice(0, 10);
  for (const h of [2, 3]) {
    const at = Date.parse(`${target}T00:00:00Z`) - h * 3600000;
    const back = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Athens", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
    if (back === "00:00") return new Date(at).toISOString();
  }
  return new Date(Date.parse(`${target}T00:00:00Z`) - 2 * 3600000).toISOString();
}
export function athensWeekStart(nowMs: number): string {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Athens", weekday: "short" }).format(new Date(nowMs));
  return athensMidnight(nowMs, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(wd));
}

// ── Reading, shared by the page and its 30-second refresh ────────
type Db = { from: (t: string) => any };
type Cached = { at: number; day: string; stats: CleanStats; automated: string[] };
let cache: Cached | null = null;
const TTL = 15 * 60000;

export async function readStats(db: Db, nowMs = Date.now()): Promise<{ stats: CleanStats; automated: string[] }> {
  const todayStart = athensMidnight(nowMs);
  if (cache && cache.day === todayStart && nowMs - cache.at < TTL) return cache;
  const since = new Date(nowMs - 10 * 86400000).toISOString();
  const rows: Row[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await db.from("sessions").select(RULE_COLUMNS).gte("started_at", since).order("started_at", { ascending: true }).order("session_id", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as Row[]));
    if ((data ?? []).length < 1000) break;
  }
  const r = cleanStats(rows, todayStart, athensWeekStart(nowMs));
  if (rows.length) cache = { at: nowMs, day: todayStart, ...r };
  return r;
}

export async function readFeed(db: Db, limit: number, automated: string[]): Promise<Row[]> {
  const { data, error } = await db.from("sessions").select(`${FEED_COLUMNS}, contact:contacts(id, first_name, last_name, company)`).order("started_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  const auto = new Set(automated);
  return ((data ?? []) as Row[]).map((s) => feedRow(s, auto));
}

function feedRow(s: Row, automated: Set<string>): Row {
  const relay = isPrivateRelay(s);
  return {
    id: s.id, session_id: s.session_id, visitor_id: s.visitor_id ?? null, contact_id: s.contact_id,
    kind: kindOf(s, automated), private_relay: relay,
    country: s.country, region: s.region ?? null, city: s.city, postal: s.postal ?? null, timezone: s.timezone ?? null,
    device_type: s.device_type, device_tier: s.device_tier ?? null, os: s.os ?? null, os_version: s.os_version ?? null,
    browser: s.browser ?? null, browser_version: s.browser_version ?? null, locale: s.locale ?? null,
    ip_company: s.ip_company ?? null, ip_asn: s.ip_asn ?? null, ip_asn_name: s.ip_asn_name ?? null, ip_is_vpn: s.ip_is_vpn ?? null, ip_is_hosting: s.ip_is_hosting ?? null,
    referrer: s.referrer, referrer_url: s.referrer_url ?? null,
    utm_source: s.utm_source ?? null, utm_medium: s.utm_medium ?? null, utm_campaign: s.utm_campaign ?? null, utm_content: s.utm_content ?? null,
    gclid: s.gclid ?? null, fbclid: s.fbclid ?? null, li_fat_id: s.li_fat_id ?? null,
    pages_visited: s.pages_visited ?? [], yachts_viewed: s.yachts_viewed ?? [], premium_yacht_views: s.premium_yacht_views ?? 0,
    time_on_site: s.time_on_site ?? 0, active_seconds: s.active_seconds ?? null, hidden_seconds: s.hidden_seconds ?? null,
    cta_clicks: s.cta_clicks ?? 0, last_cta: s.last_cta ?? null, scroll_deep: s.scroll_deep ?? false, copy_events: s.copy_events ?? 0, print_events: s.print_events ?? 0,
    compare_used: s.compare_used ?? false, cost_calc_used: s.cost_calc_used ?? false, yacht_finder_used: s.yacht_finder_used ?? false, pricing_calendar_used: s.pricing_calendar_used ?? false,
    hot_score: s.hot_score ?? null, is_hot_lead: s.is_hot_lead ?? false, lead_captured: s.lead_captured ?? false, is_return_visitor: s.is_return_visitor ?? false,
    started_at: s.started_at, ended_at: s.ended_at,
    contact: s.contact ? { id: s.contact.id, first_name: s.contact.first_name, last_name: s.contact.last_name, company: s.contact.company } : null,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
