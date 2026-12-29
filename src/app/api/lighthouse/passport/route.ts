// @ts-nocheck
import { requireUser } from "@/lib/require-user";
import { readPassport } from "@/lib/lighthouse-papers";

// The passport reader of the Lighthouse: lib/lighthouse-papers.ts, shared
// with George's own app. The passport number is never read nor kept.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(request) {
  const denied = await requireUser(request);
  if (denied) return denied;
  return readPassport(await request.formData());
}
