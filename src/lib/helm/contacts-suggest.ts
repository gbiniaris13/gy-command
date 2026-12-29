// src/lib/helm/contacts-suggest.ts
// The address book of the "new request" form: whoever wrote before, newest
// first, one line per email. Moved out of its route on 2026-12-29, unchanged,
// so that George's own app offers the same people.

import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase-server";

export async function suggestContacts() {
  try {
    const db = createServiceClient();
    const { data, error } = await db
      .from("helm_requests")
      .select("client_email, client_name, client_surname, client_title, client_whatsapp, request_type, last_activity_at")
      .not("client_email", "is", null)
      .order("last_activity_at", { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);

    // Dedupe by lowercased email, keep the most recent occurrence.
    const seen = new Set<string>();
    const contacts: Array<{
      email: string; name: string | null; surname: string | null;
      title: string | null; whatsapp: string | null; request_type: string | null;
    }> = [];
    for (const r of data ?? []) {
      const key = String(r.client_email || "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      contacts.push({
        email: r.client_email,
        name: r.client_name ?? null,
        surname: r.client_surname ?? null,
        title: r.client_title ?? null,
        whatsapp: r.client_whatsapp ?? null,
        request_type: r.request_type ?? null,
      });
      if (contacts.length >= 250) break;
    }
    return NextResponse.json({ contacts });
  } catch (e) {
    // Non-fatal: the form just shows no suggestions.
    return NextResponse.json({ contacts: [], error: (e as Error).message });
  }
}
