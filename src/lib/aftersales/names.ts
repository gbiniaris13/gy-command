// src/lib/aftersales/names.ts
// 30/11/2026: the Lighthouse list shows each card of the client network with
// the greeting it will really open with. The record alone often has only a
// title and a surname ("Ms. Castonguay"), so the list said "Hello," while
// Generate found "Hey Annie," in Gmail. Here the Helm's own resolver
// (helm/salutation.ts: Gmail metadata, never bodies) runs once per person
// and the answer is kept for two weeks in one settings row. A bounded number
// of new look-ups per call keeps the page fast; the rest fill in on the next
// open. Never a write to the person or the request.

import { createServiceClient } from "@/lib/supabase-server";
import { getSetting, setSetting } from "@/lib/google-api";
import { friendlySalutation } from "@/lib/helm/salutation";

const KEY = "aftersales_greetings_v1";
const MAX_AGE_DAYS = 14;

type Cache = Record<string, { s: string; at: string }>;

export async function resolveGreetings(people: { email: string; request_id: string }[], opts: { maxNew?: number } = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let cache: Cache = {};
  try { cache = JSON.parse((await getSetting(KEY)) ?? "{}") as Cache; } catch { cache = {}; }
  const fresh = (e: string) => !!cache[e] && Date.now() - Date.parse(cache[e].at) < MAX_AGE_DAYS * 86400000;
  const todo: { email: string; request_id: string }[] = [];
  const seen = new Set<string>();
  for (const p of people) {
    if (seen.has(p.email)) continue;
    seen.add(p.email);
    if (fresh(p.email)) out.set(p.email, cache[p.email].s);
    else todo.push(p);
  }
  const batch = todo.slice(0, opts.maxNew ?? 40);
  if (!batch.length) return out;
  const { data } = await createServiceClient()
    .from("helm_requests")
    .select("id, request_type, client_name, client_title, client_surname, client_is_family, client_email")
    .in("id", batch.map((b) => b.request_id));
  const rows = new Map(((data ?? []) as { id: string }[]).map((r) => [r.id, r]));
  let changed = false;
  for (let i = 0; i < batch.length; i += 5) {
    await Promise.all(batch.slice(i, i + 5).map(async (b) => {
      const row = rows.get(b.request_id);
      if (!row) return;
      try {
        const { salutation } = await friendlySalutation(row as never);
        if (salutation) { out.set(b.email, salutation); cache[b.email] = { s: salutation, at: new Date().toISOString() }; changed = true; }
      } catch { /* the record's greeting stays */ }
    }));
  }
  if (changed) await setSetting(KEY, JSON.stringify(cache)).catch(() => {});
  return out;
}
