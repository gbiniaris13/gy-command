// The GY Inbox API.
//   GET  → { pending, charters }
//   POST multipart { file }            → read + match; filed at once when sure,
//                                        else parked as a drop with a suggestion
//   POST json { action:"file", key, request_id, type }   → file a parked paper
//   POST json { action:"discard", key }                   → forget a parked paper
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { inboxOverview } from "@/lib/helm/inbox-documents";
import { actInbox } from "@/lib/helm/inbox-act";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  return NextResponse.json({ ok: true, ...(await inboxOverview()) });
}

export async function POST(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  return actInbox(req);
}
