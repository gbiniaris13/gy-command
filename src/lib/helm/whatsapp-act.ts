// src/lib/helm/whatsapp-act.ts
// 2026-12-29: moved out of the route unchanged, so that the page in the browser and
// George's own app (api/hooks/app-helm-talk) do the very same thing. No sign-in is
// checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { getRequest, logHelmMessage } from "@/lib/helm-admin";
import { agentFirstName } from "@/lib/helm/addressing";
import { composeWhatsApp } from "@/lib/helm/compose";

export async function actWhatsApp(id: string, body: Record<string, any>): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });


  // 2026-07-17 (George): keep the WhatsApp story WITH the request. He pastes
  // the exchange (free, no WhatsApp automation ever - the CallMeBot rule) and
  // it lands in the conversation log with a timestamp.
  if (body?.action === "log") {
    const text = String(body?.text ?? "").trim().slice(0, 8000);
    if (!text) return NextResponse.json({ error: "Nothing to log." }, { status: 400 });
    try {
      await logHelmMessage(id, { direction: null, channel: "whatsapp", body: `[WhatsApp log]\n${text}` });
      return NextResponse.json({ ok: true });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  try {
    const draft = await composeWhatsApp({
      firstName: agentFirstName(r),
      agent: r.request_type === "travel_agent",
      occasion: r.occasion || undefined,
    });
    return NextResponse.json({ ok: true, text: draft.text });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
