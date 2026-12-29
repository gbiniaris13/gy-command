// src/lib/helm/share-link-act.ts
// 2026-12-29: moved out of the route share-link unchanged, so that the page in the
// browser and George's own app (api/hooks/app-helm-proposal) do the very same
// thing. No sign-in is checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { getRequest } from "@/lib/helm-admin";
import { proposalToken } from "@/lib/helm/proposal-token";
import { editionUrl } from "@/lib/helm/edition-link";

export async function actShareLink(id: string): Promise<NextResponse> {
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (!r.proposal_pdf_path) {
    return NextResponse.json({ error: "Generate the proposal PDF first." }, { status: 400 });
  }

  try {
    // Tracked redirect link (/p/<token>) instead of the raw signed URL,
    // so we can record a real "open" when the client follows it. The
    // PDF is freshly signed at click time inside that route.
    // Always the clean custom domain for a CLIENT-shared link, never the raw
    // *.vercel.app origin George may be browsing from (2026-07-18).
    const origin = process.env.NEXT_PUBLIC_SITE_URL || "https://command.georgeyachts.com";
    const isAgent = r.request_type === "travel_agent";
    // Direct clients get the short named link (2026-10-02); agents keep the
    // signed /p/ link to the white-label PDF, which never shows George's name.
    const url = isAgent ? `${origin}/p/${proposalToken(id)}` : await editionUrl(id);
    const title = String(r.client_title || "").trim();
    const surname = String(r.client_surname || "").trim();

    let message: string;
    if (isAgent) {
      // George → agent (B2B). Since 2026-12-07 the PDF FILE goes on WhatsApp,
      // never a link (a forwarded link would show our domain to their client).
      message = "Hello, attached is the white-label charter proposal. You can forward it to your client exactly as is.";
    } else {
      const who = surname ? `${title ? title + " " : ""}${surname}` : "there";
      message = `Dear ${who},\n\nHere is your Greek charter proposal:\n${url}\n\nWarmly,\nGeorge`;
    }

    const whatsapp = String(r.client_whatsapp || "").replace(/\D/g, "");
    return NextResponse.json({ ok: true, url, message, whatsapp });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
