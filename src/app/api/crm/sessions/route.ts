import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase-server";
import { requireUser } from "@/lib/require-user";
import { readFeed, readStats } from "@/lib/visitor-clean";

/**
 * GET /api/crm/sessions?limit=50
 * Returns latest visitor sessions for the real-time feed auto-refresh.
 * 2026-12-03: people, machines and George's own visits told apart with the
 * Logbook's rule; the counts are people only.
 */
export async function GET(request: NextRequest) {
  const denied = await requireUser(request);
  if (denied) return denied;
  try {
    const supabase = createServiceClient();
    const { searchParams } = new URL(request.url);
    const limit = Math.min(Math.max(parseInt(searchParams.get("limit") ?? "100", 10) || 100, 1), 100);
    const { stats, automated } = await readStats(supabase);
    const sessions = await readFeed(supabase, limit, automated);
    return NextResponse.json({ sessions, stats });
  } catch (err) {
    console.error("[Sessions API] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
