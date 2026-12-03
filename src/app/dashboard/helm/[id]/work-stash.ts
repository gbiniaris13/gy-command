"use client";

// George's unsaved edits survive a page error (3 Dec 2026). The review panels
// hand their state here after every change. It lives in this browser tab's
// memory only: nothing is stored, nothing is sent. It comes back ONLY when the
// panel was torn down by an error; leaving the page normally drops it.

type Entry = { snap: unknown; unmountedAt: number | null; recoverable: boolean; at: number };
const live = new Map<string, Entry>();
const CRASH_WINDOW_MS = 4000;
const KEEP_MS = 30 * 60 * 1000;

export function keepWork(key: string, snap: unknown): void {
  live.set(key, { snap, unmountedAt: null, recoverable: false, at: Date.now() });
}

export function panelMounted(key: string): void {
  const e = live.get(key);
  if (e) { e.unmountedAt = null; e.recoverable = false; }
}

export function panelUnmounted(key: string): void {
  const e = live.get(key);
  if (e) e.unmountedAt = Date.now();
}

/** Called by the error boundaries: the panels that just went down are kept,
 *  anything left over from an ordinary navigation is dropped. */
export function markCrashed(): void {
  const now = Date.now();
  for (const [k, e] of live) {
    if (e.unmountedAt === null || e.recoverable) continue;
    if (now - e.unmountedAt <= CRASH_WINDOW_MS) { e.recoverable = true; e.at = now; } else live.delete(k);
  }
}

export function recoverWork<T>(key: string): T | null {
  if (typeof window === "undefined") return null;
  const e = live.get(key);
  return e && e.recoverable && Date.now() - e.at < KEEP_MS ? (e.snap as T) : null;
}
