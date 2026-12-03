// src/lib/helm/morning/render.ts
// The email. Greek, to George, one line per item and three at most. Supplier
// addresses stay inside the body; nothing but names reaches the subject.

import { SECTIONS, SECTION_TITLE, athensDay, el, type Item, type Section } from "./rules";
import { weekday, fmtInZone } from "../followup/calendar";

const BASE = "https://command.georgeyachts.com";
const DAYS = ["Κυριακή", "Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο"];
const C = { navy: "#0D1B2A", gold: "#9A7B34", soft: "#6B7280", line: "#E7E2D6", red: "#A3261B" };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type Footer = { whatsappAt: string | null; whatsappFresh: boolean; blind: string[]; supplierErrors: number; quiet: number };
export type Mail = { subject: string; html: string; text: string };

export function dayEl(now: number): string {
  const d = athensDay(now);
  return `${DAYS[weekday(d)]} ${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
}
export function subjectFor(items: Item[], now: number): string {
  const n = (s: Section) => items.filter((i) => i.section === s).length;
  return `Helm · ${dayEl(now)} · ${el(n("reply"), "απάντηση", "απαντήσεις")}, ${el(n("call"), "τηλέφωνο", "τηλέφωνα")}, ${el(n("followup"), "follow-up", "follow-ups")}`;
}

function footLines(f: Footer, now: number): string[] {
  const out: string[] = [];
  if (f.blind.length) out.push(`Προσοχή: δεν μπόρεσα να διαβάσω το Gmail για ${f.blind.join(", ")}. Δες τους με το χέρι.`);
  if (f.supplierErrors) out.push(`Δεν διάβασα ${el(f.supplierErrors, "συνομιλία supplier", "συνομιλίες suppliers")}.`);
  if (!f.whatsappFresh) out.push(f.whatsappAt ? `WhatsApp και SMS: τελευταία αντιγραφή από το Mac ${fmtInZone(Date.parse(f.whatsappAt), "Europe/Athens")}. Ό,τι ήρθε μετά δεν το έχω δει.` : "WhatsApp και SMS: δεν έχω αντιγραφή από το Mac.");
  else out.push(`WhatsApp και SMS διαβάστηκαν ως τις ${fmtInZone(Date.parse(f.whatsappAt!), "Europe/Athens").slice(11)}.`);
  if (f.quiet) out.push(`${el(f.quiet, "καρτέλα περιμένει", "καρτέλες περιμένουν")} ήσυχα την επόμενη προγραμματισμένη επαφή.`);
  void now;
  return out;
}

const MAX_DUST = 15;

export function render(items: Item[], foot: Footer, now: number, slot: "morning" | "evening"): Mail {
  const only: Section[] = slot === "evening" ? ["reply", "call"] : SECTIONS;
  const list = items.filter((i) => only.includes(i.section));
  const subject = slot === "morning" ? subjectFor(items, now) : list.length ? `Helm · ${dayEl(now)} · ακόμα ανοιχτά: ${list.length}` : `Helm · ${dayEl(now)} · όλα καθαρά`;
  const foots = footLines(foot, now);
  const T: string[] = [];
  const H: string[] = [];

  if (!list.length && slot === "evening") {
    const line = foot.blind.length ? "Δεν βρήκα κάτι ανοιχτό, αλλά δεν διάβασα όλο το Gmail." : "Όλα καθαρά για σήμερα.";
    T.push(line); H.push(`<p style="font-size:16px;color:${C.navy};margin:0 0 18px">${esc(line)}</p>`);
  } else {
    const lead = slot === "morning" ? "Γιώργο, καλημέρα. Αυτά σήμερα, με τη σειρά." : "Γιώργο, αυτά είναι ακόμα ανοιχτά από σήμερα.";
    T.push(lead, ""); H.push(`<p style="font-size:15px;color:${C.navy};margin:0 0 18px">${lead}</p>`);
    for (const s of only) {
      const of = list.filter((i) => i.section === s);
      if (!of.length) continue;
      T.push(SECTION_TITLE[s], "");
      H.push(`<div style="font-size:12px;letter-spacing:1.5px;color:${C.gold};border-top:1px solid ${C.line};padding-top:14px;margin:22px 0 10px">${SECTION_TITLE[s]}</div>`);
      const shown = s === "dust" ? of.slice(0, MAX_DUST) : of;
      for (const i of shown) {
        const url = `${BASE}/dashboard/helm/${i.requestId}`;
        const tail = [i.clientTime, i.draft ? "draft έτοιμο στην καρτέλα" : ""].filter(Boolean).join(" · ");
        T.push(`${i.late ? "ΚΑΘΥΣΤΕΡΕΙ · " : ""}${i.client} · ${i.ref} · ${i.why}`, `  ${i.action}${tail ? ` (${tail})` : ""} ${url}`);
        if (i.talking?.length) T.push(`  Πες: ${i.talking.join(" · ")}`);
        if (i.note) T.push(`  ${i.note}`);
        T.push("");
        H.push(`<div style="margin:0 0 13px;font-size:14px;line-height:1.5;color:${C.navy}">${i.late ? `<span style="color:${C.red};font-size:11px;letter-spacing:1px">ΚΑΘΥΣΤΕΡΕΙ</span> ` : ""}<b style="font-weight:600">${esc(i.client)}</b> <span style="color:${C.soft}">${esc(i.ref)}</span> · ${esc(i.why)}<br>${esc(i.action)}${tail ? ` <span style="color:${C.soft}">${esc(tail)}</span>` : ""} <a href="${url}" style="color:${C.gold}">Καρτέλα</a>${i.talking?.length ? `<br><span style="color:${C.soft}">Πες: ${esc(i.talking.join(" · "))}</span>` : ""}${i.note ? `${i.talking?.length ? " " : "<br>"}<span style="color:${C.gold}">${esc(i.note)}</span>` : ""}</div>`);
      }
      if (of.length > shown.length) { const m = `Και άλλες ${of.length - shown.length} στη λίστα.`; T.push(m, ""); H.push(`<div style="font-size:13px;color:${C.soft}">${m}</div>`); }
    }
    if (!list.length) { T.push("Τίποτα ανοιχτό σήμερα."); H.push(`<p style="font-size:14px;color:${C.navy}">Τίποτα ανοιχτό σήμερα.</p>`); }
    T.push(`Έγινε κάτι; Πάτησε «Έγινε» εδώ: ${BASE}/dashboard/helm/morning`, "");
    H.push(`<p style="margin:20px 0 0;font-size:14px"><a href="${BASE}/dashboard/helm/morning" style="color:${C.gold}">Η λίστα στο Helm, με κουμπί «Έγινε»</a></p>`);
  }
  T.push(...foots);
  H.push(`<div style="margin-top:20px;border-top:1px solid ${C.line};padding-top:12px;font-size:12px;line-height:1.55;color:${C.soft}">${foots.map(esc).join("<br>")}</div>`);
  const html = `<div style="background:#fff;padding:22px 16px"><div style="max-width:640px;margin:0 auto;font-family:Helvetica,Arial,sans-serif"><div style="font-family:Georgia,serif;font-size:21px;color:${C.navy};margin:0 0 14px">${slot === "morning" ? "Morning Helm" : "Evening Helm"} · ${dayEl(now)}</div>${H.join("")}</div></div>`;
  return { subject, html, text: T.join("\n") };
}
