// Run: npx tsx --test scripts/aftersales-tests/
// Pure checks of the After sales calendar maths, base texts and the validator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { thanksgiving, sameDayInYear, ageOn, addDays, daysBetween } from "../../src/lib/aftersales/dates";
import { baseText, greetingFor } from "../../src/lib/aftersales/templates";
import { checkAfterSales } from "../../src/lib/aftersales/validate";
import { firstNameOf, GOOGLE_REVIEW_LINK, type Charter, type Kind, type Person } from "../../src/lib/aftersales/plan";

const charter: Charter = {
  key: "c1", cabin_id: "c1", request_id: "r1", vessel: "EFFIE STAR", vessel_type: "Lagoon 51",
  from: "2026-06-27", to: "2026-07-04", port_from: "Athens", port_to: "Athens", area: "the Saronic Gulf",
  lead_email: "lead@example.com", lead_first_name: "Tricia", via_advisor: false, white_label: false, people: [],
  problem: { on: true, note: "the shower drain in one cabin", at: null, resolved_at: "2026-07-07", overdue: false },
};
const lead: Person = { email: "lead@example.com", first_name: "Tricia", name_source: "george", full_name: "Patricia Rhodes Stevens", role: "lead", dob: "1970-10-02", country: "US" };
const guest: Person = { ...lead, email: "g@example.com", first_name: "Jack", full_name: "Jack Garvey", role: "guest" };
const greek: Person = { ...guest, country: "GR" };
const advisor: Person = { ...lead, email: "a@example.com", first_name: "Nicole", full_name: "Nicole Smith", role: "advisor" };

test("dates", () => {
  assert.equal(thanksgiving(2026), "2026-11-26");
  assert.equal(thanksgiving(2027), "2027-11-25");
  assert.equal(sameDayInYear("1992-02-29", 2027), "2027-02-28");
  assert.equal(ageOn("2010-08-01", "2026-07-04"), 15);
  assert.equal(addDays("2026-07-04", 3), "2026-07-07");
  assert.equal(daysBetween("2026-07-04", "2026-07-18"), 14);
});

test("first names: never the passport name", () => {
  assert.equal(firstNameOf("STEVENS, PATRICIA RHODES"), "Patricia");
  assert.equal(firstNameOf("Mr. John Smith"), "John");
  assert.equal(firstNameOf("tricia"), "Tricia");
});

test("greetings: Hey for thank-you, review, birthday; Dear for the rest", () => {
  assert.equal(greetingFor("thank_you", lead), "Hey Tricia,");
  assert.equal(greetingFor("review", lead), "Hey Tricia,");
  assert.equal(greetingFor("anniversary", lead), "Dear Tricia,");
  assert.equal(greetingFor("holiday", lead), "Dear Tricia,");
});

test("every base text passes the rules (advisor note keeps its blanks for George)", () => {
  const cases: [Kind, Person][] = [
    ["thank_you", lead], ["thank_you", guest], ["review", lead], ["review", guest], ["review_after_problem", guest],
    ["birthday", lead], ["holiday", lead], ["holiday", greek], ["anniversary", lead], ["next_season", lead], ["advisor_report", advisor],
  ];
  for (const [k, p] of cases) {
    const d = baseText(k, charter, p, { problem_note: charter.problem.note });
    const probs = checkAfterSales(k, d, { greeting: greetingFor(k, p), fullName: p.full_name });
    if (k === "advisor_report") assert.deepEqual(probs, ["has [brackets] left to fill in"], `${k}: ${probs.join("; ")}`);
    else assert.deepEqual(probs, [], `${k}/${p.role}: ${probs.join("; ")}`);
  }
});

test("the validator catches the 2026 mistakes", () => {
  const bad = (k: Kind, body: string, subject = "Thank you for the week") => checkAfterSales(k, { subject, body }, { greeting: "Hey Tricia,", fullName: "Patricia Rhodes Stevens" });
  const ok = `Hey Tricia,\n\nThank you for trusting me with your week aboard EFFIE STAR. It was a real pleasure to look after your family in the Saronic, and I keep thinking of the evening in Hydra harbour.\n\nIf there is anything at all I can do, I am one message away.\n\nGeorge`;
  assert.ok(bad("thank_you", ok.replace("Hey Tricia,", "Dear Patricia Rhodes Stevens,")).some((p) => p.includes("first line")));
  assert.ok(bad("review", ok + "\n\nhttps://g.page/r/George-Yachts/review").some((p) => p.includes("review link")));
  assert.ok(bad("review", ok + `\n\n${GOOGLE_REVIEW_LINK}\n\nhttps://www.trustpilot.com/evaluate/georgeyachts.com`).some((p) => /Trustpilot|only the Google/.test(p)));
  assert.ok(bad("next_season", ok + "\n\nThe best yachts book up early.").some((p) => p.includes("urgency")));
  assert.ok(bad("thank_you", ok + "\n\nWould you leave us a review?").some((p) => p.includes("no review ask")));
  assert.ok(bad("thank_you", ok.replace("pleasure", "pleasure — truly")).some((p) => p.includes("long dash")));
  assert.ok(bad("thank_you", ok, "A small ask Ã¢Â€Â” would you share a review?").length > 0);
});

import { yachtName } from "../../src/lib/aftersales/plan";
test("yacht names read like names, not shouting", () => {
  assert.equal(yachtName("S/CAT SUMMER STAR"), "Summer Star");
  assert.equal(yachtName("SEABARIT LX"), "Seabarit LX");
  assert.equal(yachtName("M/CAT ELLY II"), "Elly II");
  assert.equal(yachtName("S/CAT PI 2"), "Pi 2");
  assert.equal(yachtName("EFFIE STAR"), "Effie Star");
});

test("the anniversary names a real region only", () => {
  assert.match(baseText("anniversary", { ...charter, area: "Saronic" }, lead).body, /you were in the Saronic, aboard/);
  assert.match(baseText("anniversary", { ...charter, area: "Athens to Athens, Cyclades. Syros to be included (client has an emotional tie)" }, lead).body, /you were in the Cyclades, aboard/);
  assert.match(baseText("anniversary", { ...charter, area: "Greek & International Waters" }, lead).body, /you were aboard EFFIE STAR, and/);
});

import { ungrounded, tooSimilar } from "../../src/lib/aftersales/grounding";
test("grounding: words the model adds must come from the emails", () => {
  const base = baseText("holiday", { ...charter, vessel: "Seabarit LX" }, lead).body;
  const invented = base.replace("is part of mine.", "with its fresh flavours from the galley, is part of mine.");
  assert.deepEqual(ungrounded(invented, base, "Thank you George, the week was perfect."), ["fresh", "flavours", "galley"]);
  const fromMail = base.replace("is part of mine.", "and that evening in Hydra harbour, is part of mine.");
  assert.deepEqual(ungrounded(fromMail, base, "Hydra was our favourite island, the harbour was so festive"), []);
});

test("one family never gets the same letter, even six people", () => {
  const fam: Person[] = ["Tricia", "Mark", "Caroline", "Grant", "Jack", "Madison"].map((n, i) => ({ ...lead, first_name: n, email: `${i}@x.com`, role: i ? "guest" : "lead" }));
  const c = { ...charter, people: fam };
  for (const k of ["holiday", "thank_you", "birthday"] as Kind[]) {
    const letters = fam.map((p, i) => ({ name: p.first_name, body: baseText(k, c, p, { variant: i }).body }));
    for (let i = 0; i < letters.length; i++) {
      const others = letters.filter((_, j) => j !== i);
      assert.equal(tooSimilar(letters[i].body, others, fam.map((p) => p.first_name)), null, `${k}: ${letters[i].name} reads like another`);
    }
  }
  const guests = fam.slice(1);
  const reviews = guests.map((p, i) => ({ name: p.first_name, body: baseText("review", c, p, { variant: i + 1 }).body }));
  for (let i = 0; i < reviews.length; i++) assert.equal(tooSimilar(reviews[i].body, reviews.filter((_, j) => j !== i), fam.map((p) => p.first_name)), null, `review: ${reviews[i].name}`);
});

test("every wording of every letter passes the rules", () => {
  for (let n = 0; n < 6; n++) {
    for (const [k, p] of [["thank_you", guest], ["review", guest], ["birthday", guest], ["holiday", guest], ["holiday", greek]] as [Kind, Person][]) {
      const d = baseText(k, charter, p, { variant: n });
      assert.deepEqual(checkAfterSales(k, d, { greeting: greetingFor(k, p), fullName: p.full_name }), [], `${k} variant ${n}`);
    }
  }
});

test("a draft cut off mid-sentence never passes", () => {
  const cut = "Hey Madison,\n\nFor your week aboard Effie Star, thank you. It was a real pleasure to look after you.\n\nI grew up in the Cyclades, and every charter is a little like sharing my home with a guest. My hope is that the week felt like";
  const p = checkAfterSales("thank_you", { subject: "Thank you for the week", body: cut }, { greeting: "Hey Madison,", fullName: "" });
  assert.ok(p.some((x) => x.includes('end with "George"')));
  assert.ok(p.some((x) => x.includes("mid-sentence")));
});

import { lostCategory, lostTouches } from "../../src/lib/aftersales/plan";
const lostCharter = (category: any, lost_at: string, dates_from: string | null = "2027-07-10"): Charter => ({
  ...charter, key: "lost:r9", vessel: "", people: [{ ...lead, email: "l@x.com", first_name: "Anna", full_name: "Anna Smith" }],
  lost: { category, greeting: "Dear Ms. Smith,", lost_at, request_created: "2026-08-01", dates_from, reason_text: "" },
});

test("lost: the reason comes from the Helm button first, then the analysis, else silence", () => {
  assert.equal(lostCategory("[budget] Budget · ήθελε ως 12.000", "went_silent_after_talking"), "budget");
  assert.equal(lostCategory("Δεν απάντησε σε 3 follow-ups", "never_replied"), "silence");
  assert.equal(lostCategory(null, "short_or_day_charter"), "short");
  assert.equal(lostCategory(null, null), "silence");
});

test("lost: notes fall in the January or September window, at most two, then stop", () => {
  const sil = lostTouches(lostCharter("silence", "2026-09-20"));
  assert.deepEqual(sil.map((r) => [r.kind, r.due]), [["lost_silence", "2027-01-12"], ["lost_last", "2027-09-15"]]);
  assert.deepEqual(lostTouches(lostCharter("budget", "2026-08-10")).map((r) => [r.kind, r.due]), [["lost_budget", "2027-01-12"]]);
  assert.deepEqual(lostTouches(lostCharter("short", "2026-07-01")).map((r) => r.kind), ["lost_short"]);
  assert.deepEqual(lostTouches(lostCharter("broker", "2026-11-20", "2027-07-10")).map((r) => [r.kind, r.due]), [["lost_broker", "2027-10-15"]]);
  assert.deepEqual(lostTouches(lostCharter("scope", "2026-08-10")), []);
  // Lost in February: the first window is September, the last the January after.
  assert.deepEqual(lostTouches(lostCharter("dates", "2027-02-20")).map((r) => [r.kind, r.due]), [["lost_dates", "2027-09-15"], ["lost_last", "2028-01-12"]]);
});

test("lost: every text passes the rules, and the season word follows the month", () => {
  for (const k of ["lost_budget", "lost_silence", "lost_dates", "lost_last", "lost_broker", "lost_short"] as Kind[]) {
    const c = lostCharter("silence", "2026-09-20");
    for (const due of ["2027-01-12", "2027-09-15"]) {
      const d = baseText(k, c, c.people[0], { due });
      assert.deepEqual(checkAfterSales(k, d, { greeting: "Dear Ms. Smith,", fullName: "Anna Smith" }), [], `${k} ${due}`);
      if (k === "lost_budget") assert.match(d.body, due.includes("-01-") ? /this summer/ : /next summer/);
    }
  }
});

// 30/11/2026, George: the whole client network gets the wishes, lost included.
import { rawTouches, networkTouches } from "../../src/lib/aftersales/plan";
const netCharter = (country: string | null, dob: string | null = null): Charter => ({
  ...charter, key: "net:r7", vessel: "", from: null, to: "2026-10-01", area: null, problem: { on: false, note: "", at: null, resolved_at: null, overdue: false },
  people: [{ ...lead, email: "annie@x.com", first_name: "Annie", full_name: "Annie Hall", country, dob }],
  network: { greeting: "Hi Annie,", status: "in_conversation", request_created: "2026-10-01", trade_hint: null },
});

test("network: Season's Greetings every December for everyone, Thanksgiving only when American, nothing to sell", () => {
  const r = (c: Charter) => rawTouches(c, "2026-11-30").map((x) => [x.kind, x.due]);
  assert.deepEqual(r(netCharter(null)), [["season", "2026-12-17"], ["new_year", "2026-01-01"], ["season", "2027-12-17"], ["new_year", "2027-01-01"]]);
  assert.deepEqual(r(netCharter("GR")), [["season", "2026-12-17"], ["new_year", "2026-01-01"], ["season", "2027-12-17"], ["new_year", "2027-01-01"]]);
  assert.deepEqual(r(netCharter("US")), [["season", "2026-12-17"], ["new_year", "2026-01-01"], ["holiday", "2026-11-23"], ["season", "2027-12-17"], ["new_year", "2027-01-01"], ["holiday", "2027-11-22"]]);
  assert.ok(r(netCharter(null, "1980-03-09")).some(([k, d]) => k === "birthday" && d === "2027-03-09"));
});

test("lost: the notes stay, and the wishes come too", () => {
  const kinds = rawTouches(lostCharter("silence", "2026-09-20"), "2026-11-30").map((x) => x.kind);
  assert.ok(kinds.includes("lost_silence") && kinds.includes("season"));
  assert.ok(!kinds.includes("thank_you") && !kinds.includes("review") && !kinds.includes("next_season"));
});

test("network: the cards keep the Helm greeting, pass the rules, never name a yacht", () => {
  for (const c of [netCharter("US"), { ...lostCharter("budget", "2026-08-10"), people: [{ ...lead, email: "anna@x.com", first_name: "Anna", full_name: "Anna Smith", country: "US" }] }]) {
    const p = c.people[0];
    const greeting = c.network?.greeting ?? c.lost!.greeting;
    for (const k of ["season", "holiday"] as Kind[]) {
      const d = baseText(k, c, p, { due: k === "season" ? "2026-12-17" : "2027-11-22" });
      assert.equal(d.body.split("\n")[0], greeting);
      assert.deepEqual(checkAfterSales(k, d, { greeting, fullName: p.full_name }), [], `${k} ${c.key}`);
      assert.ok(!/aboard|the yacht|EFFIE/i.test(d.body), `${k} names a yacht`);
    }
  }
});

test("network: strangers do not all get one text", () => {
  const bodies = new Set(["a@x.com", "b@y.com", "c@z.com", "d@w.com", "e@v.com", "f@u.com", "g@t.com"].map((e) => {
    const c = netCharter(null); c.people = [{ ...c.people[0], email: e }];
    return baseText("season", c, c.people[0], { due: "2026-12-17" }).body.split("\n\n").slice(1, 3).join("|");
  }));
  assert.ok(bodies.size >= 3, `only ${bodies.size} wordings`);
});
void networkTouches;
