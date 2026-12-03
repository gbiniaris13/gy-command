// src/lib/helm/yacht-asked.ts
// 2026-12-03 (George, the Aylett lesson): the yacht the client named, checked
// against the yachts on this card. Reads only what the client wrote to us (the
// "Yacht in mind" field and the yacht of the form), never what they browsed.
// Pure module, internal only.

import { readYachtInMind } from "./yacht-in-mind";
import { plainYachtName } from "./yacht-name";

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9α-ω]+/g, " ").trim();

const OPEN_ANSWER = /^(no|none|any|not sure|unsure|open|tbc|tbd|n a|nothing|undecided|flexible|recommend|you decide|dont know|don t know)\b/;

/** What the client asked for, by name or model, in their own words. */
export function askedYachts(extraction: unknown, brief: string | null | undefined): string[] {
  const out: string[] = [];
  const add = (v: string) => {
    const t = v.replace(/\s+/g, " ").trim().slice(0, 120);
    if (t && !OPEN_ANSWER.test(norm(t)) && !out.some((x) => norm(x) === norm(t))) out.push(t);
  };
  add(readYachtInMind(extraction));
  const m = String(brief ?? "").match(/^Yacht of interest:[ \t]*(.+)$/im);
  if (m) add(m[1].split(",")[0]);
  return out;
}

type CardYacht = { name?: unknown; model?: unknown; builder?: unknown; type?: unknown };

/** The asked yachts that no yacht on the card answers. Empty until the card
 *  has yachts. A model counts too: "Lagoon 55" is answered by a Lagoon 55. */
export function askedNotOnCard(extraction: unknown, brief: string | null | undefined): { missing: string[]; onCard: number } {
  const e = extraction && typeof extraction === "object" ? (extraction as { yachts?: unknown }) : {};
  const yachts = (Array.isArray(e.yachts) ? e.yachts : []).filter((y): y is CardYacht => !!y && typeof y === "object");
  if (!yachts.length) return { missing: [], onCard: 0 };
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const answers = (asked: string) => {
    const a = ` ${norm(plainYachtName(asked))} `;
    return yachts.some((y) => {
      const name = norm(plainYachtName(str(y.name)));
      if (name && (a.includes(` ${name} `) || ` ${name} `.includes(a))) return true;
      const model = norm(`${str(y.builder)} ${str(y.model)} ${str(y.type)}`);
      return !!model && ` ${model} `.includes(a);
    });
  };
  return { missing: askedYachts(extraction, brief).filter((x) => !answers(x)), onCard: yachts.length };
}
