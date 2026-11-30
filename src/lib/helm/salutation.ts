// src/lib/helm/salutation.ts
// 30/11/2026: the friendly salutation with what Gmail knows. Many requests
// carry only "Ms. Castonguay"; her emails are signed "Annie Castonguay". And
// George's own last email says whether he opened with Hey, Hi or Hello.
// Two or three metadata reads, never the bodies; any failure falls back to
// the record alone.

import { gmailFetch } from "@/lib/google-api";
import { helmSalutation, firstNameFromRecord, firstNameFromDisplay } from "./addressing";

type Row = Parameters<typeof helmSalutation>[0] & { client_email?: string | null };

async function meta(id: string): Promise<{ from: string; snippet: string } | null> {
  const r = await gmailFetch(`/messages/${id}?format=metadata&metadataHeaders=From`);
  if (!r.ok) return null;
  const m = (await r.json()) as { snippet?: string; payload?: { headers?: { name: string; value: string }[] } };
  const from = m.payload?.headers?.find((h) => h.name.toLowerCase() === "from")?.value ?? "";
  return { from, snippet: (m.snippet ?? "").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&") };
}
async function firstIds(q: string, n: number): Promise<string[]> {
  const r = await gmailFetch(`/messages?maxResults=${n}&q=${encodeURIComponent(q)}`);
  if (!r.ok) return [];
  const d = (await r.json()) as { messages?: { id: string }[] };
  return (d.messages ?? []).map((m) => m.id);
}

export async function friendlySalutation(r: Row): Promise<{ salutation: string; isAgent: boolean }> {
  const email = (r.client_email || "").trim();
  let firstName: string | null = null;
  let georgeOpening: string | null = null;
  if (email.includes("@")) {
    try {
      if (!firstNameFromRecord(r)) {
        for (const id of await firstIds(`from:${email}`, 3)) {
          const m = await meta(id);
          firstName = firstNameFromDisplay(m?.from, r.client_surname);
          if (firstName) break;
        }
      }
      const [last] = await firstIds(`to:${email} from:me`, 1);
      if (last) georgeOpening = (await meta(last))?.snippet ?? null;
    } catch { /* the record alone */ }
  }
  return helmSalutation(r, { firstName, georgeOpening });
}
