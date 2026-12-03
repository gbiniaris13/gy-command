// POST /api/hooks/website-inquiry — called by the public site whenever a
// client submits a charter inquiry form, so the request appears in The Helm
// AUTOMATICALLY (George, 2026-07-15: "όταν πελάτης κάνει request από τη
// φόρμα πρέπει να το περνάω χειροκίνητα" - no longer).
//
// Auth: Bearer NEWSLETTER_PROXY_SECRET (the shared site<->CRM secret).
// Behaviour: creates a helm_request in status 'new' via the same
// createRequest used by manual intake (contact upsert included), seeds the
// brief with everything the form knew, and pings George on Telegram with a
// direct link. Double-submit guard: an inquiry from the same email within
// 10 minutes updates nothing and returns the existing id.

import { leadDisplayName } from "@/lib/lead-name";
import { NextRequest, NextResponse, after } from "next/server";
import { createServiceClient } from "@/lib/supabase-server";
import { createRequest, setYachtInMind } from "@/lib/helm-admin";
import { detectAiSource, aiSourceLine } from "@/lib/helm/ai-source";
import { cleanYachtInMind } from "@/lib/helm/yacht-in-mind";
import { cleanVisit, storyEl } from "@/lib/helm/visit";
import { linkVisit, readStory } from "@/lib/helm/visit-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = process.env.NEWSLETTER_PROXY_SECRET;
  const provided =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || provided !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const email = String(body.email ?? "").trim().toLowerCase().slice(0, 320);
  // 2026-10-22 (George): "Micro brief" / "Concierge card lead" become the
  // name read from the email (enzo.burito@ -> Enzo Burito).
  const name = leadDisplayName(String(body.name ?? "").trim().slice(0, 160), email).slice(0, 160);
  if (!name && !email) {
    return NextResponse.json({ error: "name or email required" }, { status: 400 });
  }

  const phone = String(body.phone ?? "").trim().slice(0, 60);
  const dates = String(body.dates ?? "").trim().slice(0, 200);
  const message = String(body.message ?? "").trim().slice(0, 4000);
  const yachtName = String(body.yachtName ?? "").trim().slice(0, 120);
  // 2026-12-03: the visitor's own answer, kept as its own field, never in the
  // brief (drafts and proposals are written from the brief).
  const yachtInMind = cleanYachtInMind(body.yacht_in_mind);
  const source = String(body.source ?? "website form").trim().slice(0, 80);
  const channel = String(body.preferredChannel ?? "").trim().slice(0, 30);
  // The visitor's trail (2026-10-03): the site collects the last pages the
  // person opened, the yachts they lingered on, minutes on site and the
  // referrer, first-party only. It lands at extraction.visitor so the Helm
  // page can say "they looked at X, Y, Z" before George writes a word.
  const vc = body.visitor_context && typeof body.visitor_context === "object" ? (body.visitor_context as Record<string, unknown>) : null;
  const str = (x: unknown, n = 200) => (typeof x === "string" ? x.trim().slice(0, n) : "");
  const strList = (x: unknown, n = 12) => (Array.isArray(x) ? x.map((v) => str(v, 120)).filter(Boolean).slice(0, n) : []);
  const visitor = vc
    ? {
        pages: Array.isArray(vc.pages)
          ? (vc.pages as unknown[]).map((p) => {
              const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
              const sec = Number(o.s);
              return { path: str(o.path ?? o.p, 300), title: str(o.title ?? o.t, 160), at: str(o.at, 40), ...(Number.isFinite(sec) && sec > 0 ? { s: Math.min(1800, Math.round(sec)) } : {}) };
            }).filter((p) => p.path).slice(0, 12)
          : [],
        yachts: strList(vc.yachts_this_visit),
        yachts_history: strList(vc.yachts_history),
        minutes: Number.isFinite(Number(vc.session_minutes)) ? Number(vc.session_minutes) : null,
        arrived_from: str(vc.arrived_from, 200),
        captured_at: new Date().toISOString(),
      }
    : null;
  // 2026-12-03: the visit itself (the browser's id, the tags, the first page).
  // Its own key, never in the brief: drafts and proposals are written from that.
  const visit = cleanVisit(vc);
  const shortlist = Array.isArray(body.shortlist)
    ? (body.shortlist as { name?: string; weeklyRatePrice?: string }[])
        .map((s) => [s?.name, s?.weeklyRatePrice].filter(Boolean).join(" "))
        .filter(Boolean)
        .slice(0, 12)
    : [];

  // Double-submit guard: same email inside 10 minutes => same request.
  if (email) {
    const sb = createServiceClient();
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: recent } = await sb
      .from("helm_requests")
      .select("id, contact_id")
      .ilike("client_email", email)
      .gte("created_at", since)
      .limit(1)
      .maybeSingle();
    if (recent) {
      // The one thing a second submit may add: a yacht in mind where none was.
      if (yachtInMind) await setYachtInMind(recent.id, yachtInMind, { onlyIfEmpty: true }).catch((e) => console.error("[website-inquiry] yacht in mind not added", e));
      after(() => linkVisit(recent.contact_id, visit).catch((e) => console.error("[website-inquiry] visit not linked", e)));
      return NextResponse.json({ ok: true, action: "deduped", id: recent.id });
    }
  }

  // Plan item 13 (2026-10-08): a request that mentions ChatGPT, or arrived
  // from it, says so on its first lines and carries extraction.ai_source.
  const ai = detectAiSource({ message, arrivedFrom: visitor?.arrived_from ?? "" });

  const brief = [
    `Website inquiry (${source.replace(/_/g, " ")}).`,
    ai ? aiSourceLine(ai) : "",
    dates ? `Dates: ${dates}` : "",
    yachtName ? `Yacht of interest: ${yachtName}` : "",
    shortlist.length ? `Shortlist: ${shortlist.join("; ")}` : "",
    channel ? `Preferred channel: ${channel}` : "",
    phone ? `Phone/WhatsApp: ${phone}` : "",
    message ? `Message: ${message}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const request = await createRequest({
      client_name: name || undefined,
      client_email: email || undefined,
      client_whatsapp: phone || undefined,
      request_type: "direct_client",
      brief,
      ...((visitor && (visitor.pages.length || visitor.yachts.length)) || ai || yachtInMind || visit
        ? { extraction: { ...(visit ? { visit } : {}), ...(visitor && (visitor.pages.length || visitor.yachts.length) ? { visitor } : {}), ...(ai ? { ai_source: ai } : {}), ...(yachtInMind ? { yacht_in_mind: yachtInMind } : {}) } }
        : {}),
      actorEmail: "website-form",
    });

    // After the answer: the site waits four seconds at most, and the request is
    // already in the Helm. Nothing below can lose it.
    after(async () => {
      const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      await linkVisit(request.contact_id, visit).catch((e) => console.error("[website-inquiry] visit not linked", e));
      const story = await readStory(visit, null);
      const trail = (visitor?.yachts.length ? `είδε ${visitor.yachts.slice(0, 5).join(", ").toUpperCase()}` : "");
      try {
        const { sendTelegram } = await import("@/lib/telegram");
        await sendTelegram(
          [
            `🆕 <b>Αίτημα από το site: ${esc(name || email)}</b>`,
            [dates, yachtName, ai ? `μέσω ${ai.assistant}` : ""].filter(Boolean).map(esc).join(" · "),
            yachtInMind ? `🛥 Έχει στο μυαλό: ${esc(yachtInMind)}` : "",
            story ? `👣 ${esc(storyEl(story))}` : trail ? `👣 ${esc(trail)}` : "",
            `👉 <a href="https://gy-command.vercel.app/dashboard/helm/${request.id}">Άνοιξε την κάρτα στο Helm</a>`,
          ].filter(Boolean).join("\n"),
        );
      } catch (e) {
        console.error("[website-inquiry] telegram failed", e);
      }
    });

    return NextResponse.json({ ok: true, action: "created", id: request.id });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
