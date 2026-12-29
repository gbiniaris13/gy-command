// src/lib/aftersales/store.ts
// 2026-11-25 — After sales state, kept in ONE settings row (no migration).
// George is the only writer; every write is read-modify-write of this row.
//
//   touches   one entry per message that was generated, sent, skipped or held
//   charters  the "Κάτι πήγε στραβά" switch and its note, per charter
//   people    the first name George prefers for a person, and "never again"
//   mode      "test" (default): every Send goes to george@ with [ΔΟΚΙΜΗ];
//             "live": Send goes to the guest. Only George flips it.

import { getSetting, setSetting } from "@/lib/google-api";
import { createServiceClient } from "@/lib/supabase-server";

export const STATE_KEY = "aftersales_state_v1";
export const TEST_INBOX = "george@georgeyachts.com";

export type TouchStatus = "generated" | "sent" | "skipped";
export type TouchState = {
  status: TouchStatus;
  at: string;
  subject?: string;
  body?: string;
  generated_at?: string;
  warnings?: string[];
  message_id?: string;
  sent_to?: string;
  test?: boolean;
  test_sent_at?: string; // a test copy went to george@; the real send is still open
  skip_reason?: string;
};
export type CharterState = {
  problem?: boolean;
  problem_note?: string;
  problem_at?: string;
  resolved_at?: string;
  reminded_at?: string;
  // People George adds to a charter for the Lighthouse only (26/11/2026:
  // Megan, Matthew Colford's wife, was in copy on every email but is not in
  // any guest list). Never written to the Cabin or the port manifest.
  extra_people?: { email: string; name: string; country?: string; dob?: string; added_at: string }[];
};
export type PersonState = { first_name?: string; never?: boolean; never_at?: string };
export type LostState = { category: string; reason_el?: string; at: string };
export type AfterSalesState = {
  touches: Record<string, TouchState>;
  // Why each request was lost, read from the conversation (25/11/2026 analysis).
  lost: Record<string, LostState>;
  charters: Record<string, CharterState>;
  people: Record<string, PersonState>;
  mode: "test" | "live";
  // 25/12/2026: what may leave by itself, and since when George allowed it,
  // e.g. "new_year_partners_2027". Nothing leaves without its own key here.
  auto: Record<string, string>;
};

const EMPTY: AfterSalesState = { touches: {}, lost: {}, charters: {}, people: {}, mode: "test", auto: {} };

export async function readState(): Promise<AfterSalesState> {
  const raw = await getSetting(STATE_KEY);
  if (!raw) return structuredClone(EMPTY);
  try {
    const s = JSON.parse(raw) as Partial<AfterSalesState>;
    return {
      touches: s.touches ?? {},
      lost: s.lost ?? {},
      charters: s.charters ?? {},
      people: s.people ?? {},
      mode: s.mode === "live" ? "live" : "test",
      auto: s.auto ?? {},
    };
  } catch {
    return structuredClone(EMPTY);
  }
}

export async function writeState(s: AfterSalesState): Promise<void> {
  await setSetting(STATE_KEY, JSON.stringify(s));
}

/** The same as updateState for a job that sends by itself: a database error
 *  stops it. getSetting answers null on an error, so updateState could write
 *  an empty state over the real one, and setSetting never says it failed. */
export async function updateStateStrict(fn: (s: AfterSalesState) => void): Promise<void> {
  const db = createServiceClient();
  const { data, error } = await db.from("settings").select("value").eq("key", STATE_KEY).single();
  if (error || !data?.value) throw new Error(`state not read: ${error?.message ?? "empty"}`);
  const raw = JSON.parse(data.value) as Partial<AfterSalesState>;
  const s: AfterSalesState = { ...structuredClone(EMPTY), ...raw };
  fn(s);
  const { error: werr } = await db.from("settings").upsert({ key: STATE_KEY, value: JSON.stringify(s), updated_at: new Date().toISOString() });
  if (werr) throw new Error(`state not written: ${werr.message}`);
}

/** For George's own app (29/12/2026): the row is written only if nobody wrote
 *  it since it was read, and tried again otherwise. The New Year cards write
 *  this row as each one leaves: a move of his in the same second must not take
 *  back the mark that a card has been sent. */
export async function updateStateGuarded(fn: (s: AfterSalesState) => void): Promise<void> {
  const db = createServiceClient();
  for (let i = 0; i < 6; i++) {
    const { data, error } = await db.from("settings").select("value, updated_at").eq("key", STATE_KEY).single();
    if (error || !data?.value) throw new Error(`state not read: ${error?.message ?? "empty"}`);
    const s: AfterSalesState = { ...structuredClone(EMPTY), ...(JSON.parse(data.value) as Partial<AfterSalesState>) };
    fn(s);
    const { data: took, error: werr } = await db.from("settings")
      .update({ value: JSON.stringify(s), updated_at: new Date().toISOString() })
      .eq("key", STATE_KEY).eq("updated_at", data.updated_at).select("key");
    if (werr) throw new Error(`state not written: ${werr.message}`);
    if (took?.length) return;
    await new Promise((r) => setTimeout(r, 120 * (i + 1)));
  }
  throw new Error("state not written: it kept changing");
}

/** Read, change, write. Returns the new state. */
export async function updateState(fn: (s: AfterSalesState) => void): Promise<AfterSalesState> {
  const s = await readState();
  fn(s);
  await writeState(s);
  return s;
}

export const emailKey = (e: string) => e.trim().toLowerCase();
