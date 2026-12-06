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
// counted once per visit. `to` = the day the id went back on every visitor:
// site ebced8bc, Promote of dpl_DxLvxj4vevT7Tgr8A6jqfP5UXXEe on 6/12/2026 at
// 15:58 Athens (13:58 UTC). That day is marked too, since its first hours
// were still counted the old way.
export const INFLATED_SPANS: InflatedSpan[] = [
  {
    from: "2026-12-03",
    to: "2026-12-06",
    what: ["people", "us", "direct"],
    label: "φουσκωμένη μέτρηση από 3/12 18:17 έως 6/12 15:58 (ώρα Αθήνας): Άνθρωποι, ΗΠΑ και Απευθείας μετρήθηκαν μία φορά ανά επίσκεψη για όσους δεν είχαν αναγνωριστικό, όχι πραγματική άνοδος",
  },
];
export const INFLATED_SHORT = "φουσκωμένη μέτρηση, όχι πραγματική άνοδος";

export function inflatedOn(date: string, spans: InflatedSpan[] = INFLATED_SPANS): InflatedSpan | null {
  return spans.find((s) => date >= s.from && (s.to === null || date <= s.to)) || null;
}
