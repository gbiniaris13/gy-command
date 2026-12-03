// src/lib/helm/visit-db.ts
// The base side of visit.ts. Reads the sessions of one browser, and writes one
// thing: the client's contact on the sessions of the id that came with their
// form, so that the site can tell George when they return. Best effort always:
// a request never waits for it and never fails on it.

import { createServiceClient } from "@/lib/supabase-server";
import { isVisitorId, tellVisits, type SessionRow, type Visit, type VisitStory } from "./visit";

const COLS = "session_id,started_at,ended_at,pages_visited,yachts_viewed,time_on_site,active_seconds,referrer,utm_source,device_type,browser,country,city,timezone,ip_company,ip_asn_name,last_cta,cost_calc_used,compare_used,yacht_finder_used,pricing_calendar_used,contact_id";

/** `certain`: the browser the form was sent from. `contact`: sessions the site
 *  tied to the client when a form was sent (all there is for older requests). */
export type Tie = "certain" | "contact";

export async function readSessions(visit: Visit | null, contactId?: string | null): Promise<{ rows: SessionRow[]; tie: Tie }> {
  const db = createServiceClient();
  const by = async (col: "visitor_id" | "session_id" | "contact_id", value: string) => {
    const { data, error } = await db.from("sessions").select(COLS).eq(col, value).order("started_at", { ascending: false }).limit(200);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as SessionRow[];
  };
  if (visit && isVisitorId(visit.visitor_id)) {
    const rows = await by("visitor_id", visit.visitor_id);
    if (rows.length) return { rows, tie: "certain" };
  }
  if (visit?.session_id) {
    const rows = await by("session_id", visit.session_id);
    if (rows.length) return { rows, tie: "certain" };
  }
  return { rows: contactId ? await by("contact_id", contactId) : [], tie: "contact" };
}

/** The story for a card. null when there is none, or on any trouble. */
export async function readStory(visit: Visit | null, askedAt: string | null, contactId?: string | null): Promise<(VisitStory & { tie: Tie }) | null> {
  try {
    const { rows, tie } = await readSessions(visit, contactId);
    const story = tellVisits(rows, askedAt);
    return story && { ...story, tie };
  } catch (e) { console.error("[visit] story not read", (e as Error).message); return null; }
}

/** Ties the browser's sessions to the client. A session already tied to another
 *  client is left as it is: two people can share a computer. */
export async function linkVisit(contactId: string | null | undefined, visit: Visit | null): Promise<void> {
  if (!contactId || !visit) return;
  const db = createServiceClient();
  if (isVisitorId(visit.visitor_id)) {
    const { error } = await db.from("sessions").update({ contact_id: contactId }).eq("visitor_id", visit.visitor_id).is("contact_id", null);
    if (error) console.error("[visit] not linked", error.message);
    // The visit they wrote from is theirs, whoever used the browser before.
    if (visit.session_id) {
      const r = await db.from("sessions").update({ contact_id: contactId }).eq("session_id", visit.session_id).eq("visitor_id", visit.visitor_id);
      if (r.error) console.error("[visit] session not linked", r.error.message);
    }
  }
}
