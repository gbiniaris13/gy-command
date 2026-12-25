// 25/12/2026: the New Year cards (lib/aftersales/newyear.ts). Runs 1 to 3
// January, partners from 10:00 and clients from 16:00 Athens, a few rounds
// each so an unfinished list completes. Sends nothing unless George switched
// the group on for this year in the Lighthouse. Guarded by the middleware.
import { NextResponse } from "next/server";
import { observeCron } from "@/lib/cron-observer";
import { runNewYear } from "@/lib/aftersales/newyear";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET() {
  return observeCron("new-year-cards", async () => NextResponse.json(await runNewYear()));
}
