// @ts-nocheck
import { requireUser } from "@/lib/require-user";
import { readContract } from "@/lib/lighthouse-papers";

// The MYBA contract reader of the Lighthouse: lib/lighthouse-papers.ts,
// shared with George's own app. Charterer, vessel and dates, nothing else.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(request) {
  const denied = await requireUser(request);
  if (denied) return denied;
  return readContract(await request.formData());
}
