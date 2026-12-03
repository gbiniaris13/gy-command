import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanVisit, readVisit, storyEl, tellVisits, type SessionRow } from "../../src/lib/helm/visit";
import { measurementNotes } from "../../src/lib/logbookClean";

const ID = "0b9e2f6a-1111-4222-8333-444455556666";
const NOW = Date.parse("2026-12-03T12:00:00Z");
test("clean: keeps the id, the tags and paths, nothing else", () => {
  const v = cleanVisit({ visitor_id: ID, session_id: "abc123def", timezone: "America/New_York", attribution: { utm_source: "ig", evil: "x", gclid: 5 }, landing_page: "/yachts/one", submitted_on: "javascript:x", name: "Ann" }, NOW)!;
  assert.deepEqual(v, { visitor_id: ID, session_id: "abc123def", timezone: "America/New_York", attribution: { utm_source: "ig" }, landing_page: "/yachts/one", submitted_on: null, captured_at: "2026-12-03T12:00:00.000Z" });
  assert.deepEqual(readVisit({ visit: v, other: 1 }), v);
});
test("clean: rubbish and nothing are null", () => {
  for (const x of [null, undefined, 5, "x", {}, { visitor_id: "'; drop" }, { session_id: "a b" }, { timezone: "<b>" }]) assert.equal(cleanVisit(x, NOW), null);
  assert.equal(readVisit(null), null);
});
test("declined: the page they wrote on, no id", () => {
  const v = cleanVisit({ submitted_on: "/contact", attribution: { utm_source: "chatgpt" } }, NOW)!;
  assert.equal(v.visitor_id, null); assert.equal(v.session_id, null);
});
const s = (started_at: string, p: Partial<SessionRow> = {}): SessionRow => ({ started_at, pages_visited: ["/"], ...p });
test("tabs are one visit, half an hour apart is another, after the request is marked", () => {
  const st = tellVisits([
    s("2026-12-01T10:00:00Z", { ended_at: "2026-12-01T10:20:00Z", pages_visited: ["/", "/yachts/moon"], active_seconds: 300, utm_source: "google", device_type: "mobile", browser: "Safari" }),
    s("2026-12-01T10:05:00Z", { pages_visited: ["/yachts/moon"], active_seconds: 60 }),
    s("2026-12-02T10:00:00Z", { pages_visited: ["/yachts/Moon", "/yachts/sun"], last_cta: "whatsapp", active_seconds: 30 }),
    s("2026-12-03T10:00:00Z", { pages_visited: ["/yachts/sun"] }),
  ], "2026-12-02T12:00:00Z")!;
  assert.equal(st.count, 3); assert.equal(st.before, 2); assert.equal(st.after, 1);
  assert.equal(st.source, "google"); assert.equal(st.visits[0].tabs, 2); assert.equal(st.visits[0].seconds, 300);
  assert.deepEqual(st.yachts, [{ slug: "moon", times: 2 }, { slug: "sun", times: 2 }]);
  assert.deepEqual(st.visits[1].acts, ["tapped WhatsApp"]);
  assert.equal(storyEl(st), "3 επισκέψεις, πρώτη 1/12 · από google · είδε MOON ×2, SUN ×2 · συνολικά 6 λεπτά");
});
test("nothing to tell, broken rows", () => {
  assert.equal(tellVisits([], null), null);
  assert.equal(tellVisits([s("not a date")], null), null);
  assert.equal(tellVisits([s("2026-12-01T10:00:00Z", { pages_visited: "oops", ended_at: "bad" })], "bad")!.count, 1);
});
test("measurement notes: only inside the window", () => {
  const ch = [{ day: "2026-12-04", what: ["people" as const], label: "νέο banner" }];
  assert.equal(measurementNotes(Date.parse("2026-11-30"), Date.parse("2026-12-07"), ch).length, 1);
  assert.equal(measurementNotes(Date.parse("2026-12-07"), Date.parse("2026-12-14"), ch).length, 0);
  assert.equal(measurementNotes(Date.parse("2026-11-20"), Date.parse("2026-11-27"), ch).length, 0);
});
