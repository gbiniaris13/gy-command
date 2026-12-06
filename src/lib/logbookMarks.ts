// The Logbook's marks that the screen shows beside the numbers (rule 13,
// docs/LOGBOOK-CLEAN-RULES.md, addition of 2026-12-06). Plain data with no
// import, so the server and the browser read the same lines. Only marks:
// no number is changed or estimated.

// «Έμειναν και διάβασαν»: since 3/12 the site records time on the iPhone
// properly (pagehide and background). The column stays as it is measured now
// and is not compared with the days before (George, 6/12).
export const ENGAGED_CHANGED_FROM = "2026-12-03";
export const ENGAGED_NOTE = "από 3/12 μετριέται αλλιώς (σωστότερος χρόνος στο iPhone), δεν συγκρίνεται με πριν";

export type InflatedColumn = "people" | "us" | "direct";
export type InflatedSpan = { from: string; to: string | null; what: InflatedColumn[]; label: string };

// From 3/12 18:17 Athens (site d8264016) visitors without the visitor id were
// counted once per visit. `to` = the day the id went back on every visitor,
// written in the same hour as George's Promote of that fix; null until then.
// That day is marked too.
export const INFLATED_SPANS: InflatedSpan[] = [
  {
    from: "2026-12-03",
    to: null,
    what: ["people", "us", "direct"],
    label: "φουσκωμένη μέτρηση: Άνθρωποι, ΗΠΑ και Απευθείας μετρήθηκαν μία φορά ανά επίσκεψη για όσους δεν είχαν αναγνωριστικό, όχι πραγματική άνοδος",
  },
];
export const INFLATED_SHORT = "φουσκωμένη μέτρηση, όχι πραγματική άνοδος";

export function inflatedOn(date: string, spans: InflatedSpan[] = INFLATED_SPANS): InflatedSpan | null {
  return spans.find((s) => date >= s.from && (s.to === null || date <= s.to)) || null;
}
