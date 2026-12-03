import { cookies } from "next/headers";
import { createServerSupabaseClient } from "@/lib/supabase";
import { readFeed, readStats, type CleanStats } from "@/lib/visitor-clean";
import VisitorsClient, { type VisitorSession } from "./VisitorsClient";

// 2026-12-03: the counts are people, with the Logbook's person-or-machine
// rule (src/lib/visitor-clean.ts). Machines stay visible behind a button.
export default async function VisitorsPage() {
  const cookieStore = await cookies();
  const supabase = createServerSupabaseClient(cookieStore);

  let stats: CleanStats = { today: 0, week: 0, hot: 0, captured: 0, machinesToday: 0, machinesWeek: 0 };
  let sessions: VisitorSession[] = [];
  let failed = false;
  try {
    const r = await readStats(supabase);
    stats = r.stats;
    sessions = (await readFeed(supabase, 100, r.automated)) as VisitorSession[];
  } catch (e) {
    console.error("[visitors] read failed", e);
    failed = true;
  }

  return <VisitorsClient initialSessions={sessions} initialStats={stats} failed={failed} />;
}
