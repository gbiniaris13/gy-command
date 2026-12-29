// src/lib/helm/reply-act.ts
// 2026-12-29: moved out of the route unchanged, so that the page in the browser and
// George's own app (api/hooks/app-helm-talk) do the very same thing. No sign-in is
// checked here: whoever calls has checked it.
import { NextResponse } from "next/server";
import { getRequest, getMessages, logHelmMessage } from "@/lib/helm-admin";
import { createServiceClient } from "@/lib/supabase-server";
import { friendlySalutation } from "@/lib/helm/salutation";
import { composeReply } from "@/lib/helm/compose";
import { sendHelmEmail } from "@/lib/helm/gmail-send";

export async function actReply(id: string, body: Record<string, any>): Promise<NextResponse> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await getRequest(id);
  if (!r) return NextResponse.json({ error: "not-found" }, { status: 404 });
  if (!r.gmail_thread_id) {
    return NextResponse.json({ error: "No proposal thread yet - send the proposal first." }, { status: 400 });
  }

  const msgs = await getMessages(id);
  const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound" && (m.body ?? "").trim());
  const { salutation, isAgent } = await friendlySalutation(r);

  const action = body?.action;

  if (action === "generate") {
    if (!lastInbound) {
      return NextResponse.json({ error: "No incoming reply to respond to yet. Check replies first." }, { status: 400 });
    }
    try {
      const draft = await composeReply({
        salutation,
        agent: isAgent,
        client_reply: lastInbound.body || "",
        brief: r.brief || undefined,
        original_email: r.email_intro || undefined,
      });
      return NextResponse.json({ ok: true, body: draft.body });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  if (action === "send") {
    const emailBody = (body?.body ?? "").toString().trim();
    const to = (r.client_email ?? "").toString().trim();
    if (!to) return NextResponse.json({ error: "No recipient email on this request." }, { status: 400 });
    if (!emailBody) return NextResponse.json({ error: "The reply body is empty - generate or write a draft first." }, { status: 400 });

    try {
      const sent = await sendHelmEmail({ utm: { source: "helm", campaign: "reply" },
        to,
        subject: r.email_subject || "Your Greek charter",
        body: emailBody,
        threadId: r.gmail_thread_id || undefined,
        inReplyTo: r.gmail_last_message_id || undefined,
      });
      await logHelmMessage(id, {
        direction: "outbound",
        channel: "email",
        body: `[Reply]\n\n${emailBody}`,
        gmail_message_id: sent.messageId,
      });
      const db = createServiceClient();
      await db
        .from("helm_requests")
        .update({ gmail_last_message_id: sent.messageId, updated_at: new Date().toISOString() })
        .eq("id", id);
      return NextResponse.json({ ok: true, sent: 1 });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 500 });
    }
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
