// src/lib/helm/morning/ready.ts
// The follow-up text that waits on a request, only while nothing has been said
// since it was written. Read only. Used by the page in the browser and by
// George's own app.
import { getMessages, getRequestLight } from "@/lib/helm-admin";
import { loadPrepared } from "@/lib/helm/morning/state";
import { readGmailByAddress } from "@/lib/helm/followup/context";
import { readFollowupSettings } from "@/lib/helm/followup/settings";
import type { FollowUpResult } from "@/lib/helm/followup/engine";

export async function readyDraft(id: string): Promise<{ draft: FollowUpResult | null } | "not-found"> {
  const p = await loadPrepared<FollowUpResult>(id);
  if (!p) return { draft: null };
  const r = await getRequestLight(id);
  if (!r) return "not-found";
  const settings = readFollowupSettings(r.extraction);
  const gm = await readGmailByAddress([r.client_email ?? "", ...(settings.extra_emails ?? [])], p.at, 10, { light: true });
  const spoken = gm.items.some((i) => i.ts > p.at) || (await getMessages(id)).some((m) => m.direction && m.created_at > p.at);
  return { draft: !gm.ok || spoken ? null : p.result };
}
