// POST /p/<token>/event — Salon engagement beacons (2026-07-16).
// Token-authed (same HMAC as the page); the browser sends
//   { t: "view" | "yacht" | "pdf" | "wa", y?: "<yacht name>" }
// Counters land in extraction.salon (no schema change):
//   { views, first_at, last_at, yachts: {name: count}, pdf, wa }
// George's signal, never the client's problem: any failure returns ok.
//
// Telegram pings — the broker superpower, throttled so it informs, not spams:
//   • "view": at most one ping per 6 hours per request,
//   • "yacht" (This one interests us): ALWAYS pings + logs a helm_message
//     note, because that is a buying signal George acts on immediately.

import { isHouseEmail } from "@/lib/house-user";
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createServiceClient } from "@/lib/supabase-server";
import { getRequest, saveExtraction } from "@/lib/helm-admin";
import { resolveEditionRef } from "@/lib/helm/edition-link";
import { staffSig } from "@/lib/email-tracking";
import { ipFrom, isHouseIp, noteHouseIp } from "@/lib/house-ip";
import { logTrail, TRAIL_ONLY } from "@/lib/helm/edition-trail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Is the person opening the Salon George himself (logged into the dashboard on
// this browser)? His own previews must never count as a client open or ping
// Telegram (2026-07-18: "δεν το έχω στείλει, γιατί λέει opened 2x").
async function isAdminViewer(): Promise<boolean> {
  try {
    const jar = await cookies();
    // Fast path (2026-08-05): the durable house marker set by the middleware
    // on any device George has signed in on. A live session is not required,
    // which is the whole point: he opens his own links from his phone and out
    // of his own inbox, with no session on that request, and those were being
    // counted as client opens.
    if (jar.get("gy_staff")?.value === "1") return true;
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { cookies: { getAll: () => jar.getAll(), setAll: () => {} } },
    );
    const { data: { user } } = await supabase.auth.getUser();
    return isHouseEmail(user?.email);
  } catch {
    return false;
  }
}

type SalonStats = {
  views?: number;
  first_at?: string;
  last_at?: string;
  last_ping_at?: string;
  yachts?: Record<string, number>;
  pdf?: number;
  wa?: number;
  /** seconds spent on each yacht's page (2026-10-02) */
  dwell?: Record<string, number>;
  /** the last 48-hour hold the client asked for (2026-10-02) */
  hold?: { yacht: string; at: string };
  /** "Ask George about her" taps, per yacht (2026-10-02) */
  wa_yachts?: Record<string, number>;
};

const PING_GAP_MS = 6 * 3600 * 1000;

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;
  const id = await resolveEditionRef(token || "");
  if (!id) return NextResponse.json({ ok: true }); // never help enumeration

  const body = (await req.json().catch(() => ({}))) as { t?: string; y?: string; s?: unknown; gs?: unknown; k?: unknown } & Record<string, unknown>;

  // 2026-11-05: opened from George's own copy of the email (?gs=, see
  // lib/sent-copy.ts). The house, whatever the browser: record nothing and
  // stamp the durable marker here too, so later visits need no link.
  const ip = ipFrom(req.headers);
  const ua = req.headers.get("user-agent");
  if (typeof body.gs === "string" && body.gs === staffSig(id)) {
    await noteHouseIp(ip, ua);
    const res = NextResponse.json({ ok: true, self: true });
    res.cookies.set("gy_staff", "1", {
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      ...(process.env.NODE_ENV === "production" ? { domain: ".georgeyachts.com" } : {}),
    });
    return res;
  }

  // George previewing his own edition is not a client signal — record nothing.
  if (await isAdminViewer()) {
    await noteHouseIp(ip, ua);
    return NextResponse.json({ ok: true, self: true });
  }

  // 2026-11-06: nor is anything else on his own network (his iPhone, the
  // Gmail and WhatsApp in-app browsers, Safari). See lib/house-ip.ts.
  if (await isHouseIp(ip)) return NextResponse.json({ ok: true, self: true });

  // 2026-12-11: the step-by-step trail (lib/helm/edition-trail.ts). Moves
  // only the trail knows (page turns, time away, photos, brochure) are
  // written there and nowhere else; the counters below never see them.
  if (body.t === "trail") {
    const k = String(body.k || "");
    if (TRAIL_ONLY.has(k)) await logTrail(id, k, body, req.headers, ip);
    return NextResponse.json({ ok: true });
  }

  try {
    const t = String(body.t || "");
    const yacht = String(body.y || "").slice(0, 80);
    // 2026-10-02: "dwell" (seconds on a yacht page) and "hold" (ask the owner
    // to hold her dates 48h) join the signals.
    if (!["view", "yacht", "pdf", "wa", "dwell", "hold", "cabin"].includes(t)) return NextResponse.json({ ok: true });
    const secs = Math.max(0, Math.min(1800, Math.round(Number(body.s) || 0)));

    const r = await getRequest(id);
    if (!r) return NextResponse.json({ ok: true });

    const ex = (r.extraction && typeof r.extraction === "object"
      ? r.extraction
      : {}) as Record<string, unknown>;
    const s: SalonStats = (ex.salon && typeof ex.salon === "object" ? ex.salon : {}) as SalonStats;
    const now = new Date().toISOString();

    if (t === "view") {
      s.views = (s.views ?? 0) + 1;
      s.first_at = s.first_at ?? now;
      s.last_at = now;
    } else if (t === "pdf") {
      s.pdf = (s.pdf ?? 0) + 1;
    } else if (t === "wa") {
      s.wa = (s.wa ?? 0) + 1;
    } else if (t === "yacht" && yacht) {
      s.yachts = s.yachts ?? {};
      s.yachts[yacht] = (s.yachts[yacht] ?? 0) + 1;
    } else if (t === "dwell" && yacht && secs >= 8) {
      s.dwell = s.dwell ?? {};
      s.dwell[yacht] = Math.min(36000, (s.dwell[yacht] ?? 0) + secs);
      s.last_at = now;
    } else if (t === "hold" && yacht) {
      s.hold = { yacht, at: now };
    }
    if (t === "wa" && yacht) {
      s.wa_yachts = s.wa_yachts ?? {};
      s.wa_yachts[yacht] = (s.wa_yachts[yacht] ?? 0) + 1;
    }

    // Telegram — throttled views, instant buying signals.
    const client = r.client_surname || r.client_name || r.client_email || "Client";
    let ping: string | null = null;
    if (t === "view") {
      const last = s.last_ping_at ? Date.parse(s.last_ping_at) : 0;
      if (Date.now() - last > PING_GAP_MS) {
        ping = `👀 <b>${client}</b> is reading the proposal right now (Salon, view #${s.views}).`;
        s.last_ping_at = now;
      }
    } else if (t === "yacht" && yacht) {
      ping = `⭐ <b>${client}</b> pressed “This one interests us” on <b>${yacht}</b>. Call while it's warm.`;
    } else if (t === "hold" && yacht) {
      ping = `🔥 <b>${client}</b> asks you to hold the dates of <b>${yacht}</b> for 48 hours. Ask the owner and confirm to them today.`;
    } else if (t === "wa" && yacht) {
      ping = `💬 <b>${client}</b> opened WhatsApp to ask about <b>${yacht}</b>.`;
    }

    await saveExtraction(id, { ...ex, salon: s });

    if ((t === "yacht" || t === "hold") && yacht) {
      const db = createServiceClient();
      await db.from("helm_messages").insert({
        request_id: id,
        direction: null,
        channel: "note",
        body: t === "hold" ? `[Salon] Client asked to hold ${yacht} for 48 hours.` : `[Salon] Client marked interest in ${yacht}.`,
      });
    }

    // 2026-08-18, George: "θέλω όλα να μου έρχονται με mail, κάποιες έρχονται
    // μόνο στο Telegram". The Salon was Telegram-only since July, which is why
    // a client reading a live proposal was a message he could scroll past.
    // Both channels now, and the email carries the fuller picture.
    if (ping) {
      const plain = ping.replace(/<[^>]+>/g, "");
      try {
        const { sendTelegram } = await import("@/lib/telegram");
        await sendTelegram(ping);
      } catch (e) {
        console.error("[salon-event] telegram failed", e);
      }
      try {
        const { emailGeorgeReport, athensTime } = await import("@/lib/email-tracking");
        const subject =
          t === "yacht" ? `Interest marked: ${yacht}`
          : t === "hold" ? `HOLD asked: ${yacht} for ${client}`
          : t === "wa" ? `${client} asks about ${yacht}`
          : `${client} is reading the proposal`;
        const lines = [
          plain,
          ``,
          `Client:   ${client}`,
          `Contact:  ${r.client_email || "no email on file"}`,
          `At:       ${athensTime(now)} (Athens)`,
          `Views:    ${s.views ?? 0}`,
        ];
        if (s.first_at) lines.push(`First:    ${athensTime(s.first_at)} (Athens)`);
        if (s.yachts && Object.keys(s.yachts).length) {
          lines.push(``, `Yachts opened:`);
          for (const [name, n] of Object.entries(s.yachts)) lines.push(`  ${name}  x${n}`);
        }
        if (s.pdf) lines.push(`PDF downloads: ${s.pdf}`);
        lines.push(
          ``,
          `Your own previews never reach here - the dashboard cookie filters them out before anything is counted.`,
        );
        await emailGeorgeReport(subject, lines.join("\n"));
      } catch (e) {
        console.error("[salon-event] email failed", e);
      }
    }

    // 2026-12-11: the same signal, also as a step in the trail (dwell is
    // already there as page time). Last, after the counters and the pings,
    // so it can never delay them; logTrail never throws.
    if (t !== "dwell") await logTrail(id, t, body, req.headers, ip);
  } catch (e) {
    console.error("[salon-event]", e);
  }
  return NextResponse.json({ ok: true });
}
