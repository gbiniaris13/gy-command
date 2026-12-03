// src/lib/helm/morning/state.ts
// What the Morning Helm remembers between mornings. Settings rows only: it
// never writes to helm_requests, so it cannot race the Helm's own saves.

import { getSetting, setSetting } from "@/lib/google-api";
import type { DoneMap, Item, Read } from "./rules";

const K = { reads: "morning_helm_reads", views: "morning_helm_views", done: "morning_helm_done", sent: "morning_helm_sent", last: "morning_helm_last" };

async function load<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await getSetting(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

export type ReadCache = Record<string, { ts: string; v: number; read: Read }>;
export type ViewSnaps = Record<string, { t: string; v: number }[]>;
export const READ_VERSION = 5;

export const loadReads = () => load<ReadCache>(K.reads, {});
export const saveReads = (r: ReadCache) => setSetting(K.reads, JSON.stringify(r));
export const loadViews = () => load<ViewSnaps>(K.views, {});
export const saveViews = (v: ViewSnaps) => setSetting(K.views, JSON.stringify(v));
export const loadDone = () => load<DoneMap>(K.done, {});
export async function saveDone(patch: DoneMap): Promise<void> {
  const all = { ...(await loadDone()), ...patch };
  const floor = new Date(Date.now() - 120 * 86400000).toISOString();
  await setSetting(K.done, JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, d]) => d.at > floor))));
}

/** The list as last built, so the page opens at once. */
export type LastList = { at: string; items: Item[] };
export const loadLast = () => load<LastList | null>(K.last, null);
export const saveLast = (l: LastList) => setSetting(K.last, JSON.stringify(l));

/** Once per slot per Athens day, even if Vercel delivers a cron twice. */
export async function alreadySent(slot: string, day: string): Promise<boolean> {
  return (await load<Record<string, string>>(K.sent, {}))[slot] === day;
}
export async function markSent(slot: string, day: string): Promise<void> {
  await setSetting(K.sent, JSON.stringify({ ...(await load<Record<string, string>>(K.sent, {})), [slot]: day }));
}

// ── Prepared drafts (text only, in the card; nothing is ever sent) ─────────
export type Prepared<T = unknown> = { at: string; newest: string; result: T };
const draftKey = (id: string) => `helm_prepared_draft_${id}`;
export async function loadPrepared<T>(id: string): Promise<Prepared<T> | null> {
  const p = await load<Prepared<T> | null>(draftKey(id), null);
  return p && Date.now() - Date.parse(p.at) < 20 * 3600000 ? p : null;
}
export const savePrepared = (id: string, p: Prepared) => setSetting(draftKey(id), JSON.stringify(p));
