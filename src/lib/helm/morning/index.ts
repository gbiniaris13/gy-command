// src/lib/helm/morning/index.ts
// GEORGE'S MORNING HELM. Builds the list, sends it to George and to nobody
// else. The recipient is a constant: no request, no setting can change it.

import { gmailFetch } from "@/lib/google-api";
import { tagSiteLinks } from "@/lib/utm";
import { getMessages, getRequest } from "@/lib/helm-admin";
import { generateFollowUp, type HelmRow } from "../followup/engine";
import { collect } from "./collect";
import { buildItems, plannedQuietly, athensDay, type Item } from "./rules";
import { render, type Mail } from "./render";
import { loadDone, alreadySent, markSent, savePrepared, saveLast } from "./state";

const GEORGE = "george@georgeyachts.com";

export async function buildList(opts: { now?: number; save?: boolean; ai?: boolean; suppliers?: boolean } = {}) {
  const now = opts.now ?? Date.now();
  const c = await collect({ ...opts, now });
  const items = buildItems(c.facts, c.won, await loadDone(), now);
  return { now, items, facts: c.facts, foot: { ...c.notes, quiet: plannedQuietly(c.facts, items, now) } };
}

export async function buildMail(slot: "morning" | "evening", opts: { now?: number; save?: boolean } = {}): Promise<Mail & { items: Item[] }> {
  const b = await buildList(opts);
  if (opts.save) await saveLast({ at: new Date(b.now).toISOString(), items: b.items });
  return { ...render(b.items, b.foot, b.now, slot), items: b.items };
}

function rawEmail(subject: string, text: string, html: string): string {
  const utm = { source: "internal", campaign: "helm-report" } as const;
  const boundary = `boundary_${Date.now()}`;
  return Buffer.from([
    `From: GY Command <${GEORGE}>`, `To: ${GEORGE}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap64(tagSiteLinks(text, utm)),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap64(tagSiteLinks(html, utm)),
    `--${boundary}--`,
  ].join("\r\n")).toString("base64url");
}
const wrap64 = (s: string) => (Buffer.from(s, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");

export async function mailGeorge(m: Mail, tag = ""): Promise<boolean> {
  const res = await gmailFetch("/messages/send", { method: "POST", body: JSON.stringify({ raw: rawEmail(tag + m.subject, m.text, m.html) }) });
  return res.ok;
}

export async function sendSlot(slot: "morning" | "evening", now = Date.now()): Promise<{ sent: boolean; skipped?: string; subject?: string; counts?: Record<string, number> }> {
  const day = athensDay(now);
  if (await alreadySent(slot, day)) return { sent: false, skipped: "already sent today" };
  const m = await buildMail(slot, { now, save: true });
  const sent = await mailGeorge(m);
  if (sent) await markSent(slot, day);
  const counts: Record<string, number> = {};
  for (const i of m.items) counts[i.section] = (counts[i.section] ?? 0) + 1;
  return { sent, subject: m.subject, counts };
}

/** Text ready in the card for what is due today, written by the follow-up
 *  engine. Stored beside the request, shown on George's click, never sent. */
export async function prepareDrafts(opts: { now?: number; max?: number; deadlineMs?: number } = {}): Promise<{ prepared: string[]; skipped: number; failed: string[] }> {
  const started = Date.now();
  const deadline = started + (opts.deadlineMs ?? 150000);
  const b = await buildList({ now: opts.now, suppliers: false });
  const factOf = new Map(b.facts.map((f) => [f.id, f]));
  const want = b.items.filter((i) => ["reply", "followup"].includes(i.section) && !i.draft && !i.key.startsWith("first:") && ["sent", "in_conversation", "negotiating"].includes(factOf.get(i.requestId)?.status ?? "")).slice(0, opts.max ?? 12);
  const out = { prepared: [] as string[], skipped: 0, failed: [] as string[] };
  let k = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (k < want.length) {
      const it = want[k++];
      // A draft takes up to 100 s: no new one starts without room to finish.
      if (Date.now() > deadline) { out.skipped++; continue; }
      try {
        const row = await getRequest(it.requestId);
        if (!row) continue;
        const result = await generateFollowUp(row as unknown as HelmRow, await getMessages(it.requestId));
        if (result.next_touch.channel === "none" || !(result.next_touch.body ?? "").trim()) { out.failed.push(it.client); continue; }
        const stats = result.facts;
        await savePrepared(it.requestId, { at: new Date().toISOString(), newest: newestOf(b, it.requestId) ?? stats.last_inbound_at ?? "", result });
        out.prepared.push(it.client);
      } catch { out.failed.push(it.client); }
    }
  }));
  return out;
}
function newestOf(b: Awaited<ReturnType<typeof buildList>>, id: string): string | null {
  return b.facts.find((f) => f.id === id)?.newest ?? null;
}