// src/app/api/aftersales/route.ts
// 2026-11-25 — After sales. GET = the calendar. POST = one action by George.
// What they do lives in lib/aftersales/act.ts, shared with George's own app.

import { NextResponse } from "next/server";
import { requireUser } from "@/lib/require-user";
import { actAfterSales, afterSalesView, type AfterSalesBody } from "@/lib/aftersales/act";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  // Local read-only preview (same switch as the middleware's layout preview):
  // only on localhost with DEV_LAYOUT_PREVIEW=1, never true in production.
  const localPreview = new URL(req.url).hostname === "localhost" && process.env.DEV_LAYOUT_PREVIEW === "1";
  const denied = localPreview ? null : await requireUser(req);
  if (denied) return denied;
  const days = Math.min(400, Math.max(1, Number(new URL(req.url).searchParams.get("days")) || 75));
  return NextResponse.json(await afterSalesView(days));
}

export async function POST(req: Request) {
  const denied = await requireUser(req);
  if (denied) return denied;
  return actAfterSales((await req.json().catch(() => ({}))) as AfterSalesBody);
}
