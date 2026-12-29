// src/lib/app-once.ts
// 2026-12-29: one at a time. A slow move of George's own app leaves a line in
// `settings` while it runs. The key is the table's own, so of two taps together
// only one can write it, and a letter whose answer was lost is not sent again
// before he says so.

import { createServiceClient } from "@/lib/supabase-server";

export const TWICE_MS = 10 * 60_000;

/** true: it is ours to do. "busy": it is being done. "unsure": it was begun and never came back. */
export async function beginOnce(key: string, runsMs: number, again = false): Promise<true | "busy" | "unsure"> {
  const db = createServiceClient(), now = new Date();
  const { error } = await db.from("settings").insert({ key, value: "running", updated_at: now.toISOString() });
  if (!error) return true;
  if (error.code !== "23505") throw new Error(error.message);
  const { data } = await db.from("settings").select("value, updated_at").eq("key", key).maybeSingle();
  if (!data) return "busy"; // it finished this very moment: he presses again
  const age = now.getTime() - Date.parse(String(data.updated_at));
  if (data.value === "running" && age < runsMs) return "busy";
  if (age < TWICE_MS && !again) return "unsure";
  const { data: took } = await db.from("settings").update({ value: "running", updated_at: now.toISOString() })
    .eq("key", key).eq("updated_at", data.updated_at).select("key");
  return took?.length ? true : "busy";
}

export async function finishOnce(key: string, unsure = false) {
  const db = createServiceClient();
  try {
    if (unsure) await db.from("settings").update({ value: "unsure" }).eq("key", key);
    else await db.from("settings").delete().eq("key", key);
  } catch { /* it goes stale by itself */ }
}
