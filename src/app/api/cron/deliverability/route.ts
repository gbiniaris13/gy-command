import { NextRequest, NextResponse } from "next/server";
import { sendTelegram } from "@/lib/telegram";
import { observeCron } from "@/lib/cron-observer";

/**
 * Check if a DNS TXT record contains a given prefix.
 */
async function checkDnsRecord(
  domain: string,
  prefix: string
): Promise<boolean> {
  try {
    // Use Google DNS-over-HTTPS for serverless-friendly DNS lookups
    const res = await fetch(
      `https://dns.google/resolve?name=${domain}&type=TXT`,
      { headers: { Accept: "application/dns-json" } }
    );
    if (!res.ok) return false;

    const data = await res.json();
    const answers = data.Answer ?? [];
    return answers.some(
      (a: { data?: string }) =>
        typeof a.data === "string" &&
        a.data.toLowerCase().includes(prefix.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * Weekly cron (Sundays 08:00 UTC): email deliverability monitor.
 * Checks SPF, DKIM, DMARC records.
 */
async function _observedImpl(request: NextRequest): Promise<Response> {
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const domain = "georgeyachts.com";

    // DNS checks in parallel
    const [hasSPF, hasDKIM, hasDMARC] = await Promise.all([
      checkDnsRecord(domain, "v=spf1"),
      checkDnsRecord(`google._domainkey.${domain}`, "v=DKIM1").then(
        async (found) => {
          // Also try default selector
          if (found) return true;
          return checkDnsRecord(`default._domainkey.${domain}`, "v=DKIM1");
        }
      ),
      checkDnsRecord(`_dmarc.${domain}`, "v=DMARC1"),
    ]);

    const spfIcon = hasSPF ? "\u2705" : "\u274C";
    const dkimIcon = hasDKIM ? "\u2705" : "\u274C";
    const dmarcIcon = hasDMARC ? "\u2705" : "\u274C";

    const report = [
      `<b>Weekly Deliverability Report</b>`,
      "",
      `SPF: ${spfIcon}`,
      `DKIM: ${dkimIcon}`,
      `DMARC: ${dmarcIcon}`,
    ].join("\n");

    await sendTelegram(report);

    return NextResponse.json({
      ok: true,
      spf: hasSPF,
      dkim: hasDKIM,
      dmarc: hasDMARC,
    });
  } catch (err) {
    console.error("[Deliverability] Error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Unknown error" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest): Promise<Response> {
  return observeCron("deliverability", () => _observedImpl(request));
}
