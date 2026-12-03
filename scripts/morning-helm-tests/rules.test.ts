// npx tsx --test scripts/morning-helm-tests/*.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { buildItems, callWindow, businessHours, balanceDue, missingBasics, slotFor, isAutoOutbound, isDone, wonItems, EMPTY_READ, athensDay, type Facts, type WonFact, type DoneMap } from "../../src/lib/helm/morning/rules";
import { checkRead } from "../../src/lib/helm/morning/read";
import { render, subjectFor } from "../../src/lib/helm/morning/render";

const NOW = Date.parse("2026-12-03T06:30:00Z"); // Thursday 08:30 Athens
const ago = (h: number) => new Date(NOW - h * 3600000).toISOString();
const base: Facts = {
  id: "a", status: "in_conversation", ref: "GY0112261228", client: "Ms. Test Client", isAgent: false, email: "a@b.com", phone: "+13105550000", tz: "America/New_York", tzGuess: false,
  createdAt: ago(200), budget: "40000", guests: "8", datesFrom: "2027-06-10", blind: false, lastIn: ago(100), lastInChannel: "email", lastOut: ago(90), everOut: true, read: EMPTY_READ, lastCall: ago(300),
  followUpAt: "2026-12-10T10:00:00Z", step: { touch: "insider_tip" }, sentAt: ago(150), hasPlan: true, clientDate: null, views: 0, viewsLast72h: 0, lastView: null, hold: null,
  optionExpires: null, earlyBooking: null, lastActivity: ago(90), planNext: "2026-12-10", contractDocs: [], yachtInMind: null, proposalSent: true, suppliers: [], draftReady: false, newest: ago(90),
};
const f = (p: Partial<Facts>): Facts => ({ ...base, ...p });
const run = (p: Partial<Facts>, done: DoneMap = {}, now = NOW) => buildItems([f(p)], [], done, now);
const sec = (p: Partial<Facts>, done: DoneMap = {}) => run(p, done).map((i) => i.section);

test("quiet client, planned ahead: nothing", () => assert.deepEqual(sec({}), []));
test("unanswered 30 h: section 1, late; answered or a call logged: gone", () => {
  const i = run({ lastIn: ago(30), lastOut: ago(40) })[0];
  assert.equal(i.section, "reply"); assert.equal(i.late, true);
  assert.deepEqual(sec({ lastIn: ago(30), lastOut: ago(1) }), []);
});
test("a bare thank you is not waiting for an answer", () => assert.deepEqual(sec({ lastIn: ago(30), lastOut: ago(40), read: { ...EMPTY_READ, needsReply: false } }), []));
test("no judgement at all: the message counts as unanswered", () => assert.deepEqual(sec({ lastIn: ago(3), lastOut: ago(40) }), ["reply"]));
test("new request never answered, any age", () => assert.deepEqual(sec({ status: "new", lastIn: null, lastOut: null, everOut: false, lastCall: null, createdAt: ago(500) }), ["reply"]));
test("promise overdue goes to section 1, future does not", () => {
  const p = (due: string) => ({ read: { ...EMPTY_READ, promises: [{ quote: "I will check with the owner", what_el: "να ρωτήσεις τον owner", due }] } });
  assert.equal(run(p("2026-12-02"))[0].late, true);
  assert.equal(run(p("2026-12-03"))[0].late, false);
  assert.deepEqual(sec(p("2026-12-04")), []);
});
test("longest wait first, late on top", () => {
  const l = buildItems([f({ id: "1", email: "1@x", lastIn: ago(2), lastOut: ago(9) }), f({ id: "2", email: "2@x", lastIn: ago(50), lastOut: ago(60) }), f({ id: "3", email: "3@x", lastIn: ago(26), lastOut: ago(60) })], [], {}, NOW);
  assert.deepEqual(l.map((i) => i.requestId), ["2", "3", "1"]);
});
test("call: asked, 3 opens, will revert, hot and never spoken", () => {
  assert.match(run({ read: { ...EMPTY_READ, wantsCall: { at: ago(48) } } })[0].why, /θέλει να μιλήσετε/);
  assert.match(run({ views: 6, viewsLast72h: 3, lastView: ago(5), lastIn: ago(200), lastOut: ago(90) })[0].why, /3 φορές/);
  assert.match(run({ lastIn: ago(100), read: { ...EMPTY_READ, needsReply: false, willRevert: { at: ago(100) } } })[0].why, /θα επανέλθει/);
  assert.match(run({ lastCall: null })[0].why, /ποτέ με φωνή/);
});
test("call: gone after a call, after 'no calls', after a no, or before an agreed date", () => {
  const asked = { read: { ...EMPTY_READ, wantsCall: { at: ago(48) } } };
  assert.deepEqual(sec({ ...asked, lastCall: ago(10) }), []);
  assert.deepEqual(sec({ read: { ...asked.read, noCalls: true } }), []);
  assert.deepEqual(sec({ lastCall: null, read: { ...EMPTY_READ, declined: true } }), []);
  assert.deepEqual(sec({ lastCall: null, clientDate: "2027-01-04" }), []);
});
test("two opens are not three; an unknown count claims nothing", () => {
  assert.deepEqual(sec({ views: 4, viewsLast72h: 2, lastView: ago(5), lastIn: ago(300) }), []);
  assert.deepEqual(sec({ views: 4, viewsLast72h: null, lastView: ago(5), lastIn: ago(300) }), []);
});
test("a blind Gmail never produces an unanswered or call line", () => assert.deepEqual(sec({ blind: true, lastIn: ago(50), lastOut: null, lastCall: null }), []));
test("follow-up of the plan; none if he wrote today; none for Lost or Won by construction", () => {
  assert.deepEqual(sec({ followUpAt: "2026-12-03T13:00:00Z", planNext: "2026-12-03" }), ["followup"]);
  assert.deepEqual(sec({ followUpAt: "2026-12-03T13:00:00Z", planNext: "2026-12-03", lastOut: ago(1) }), []);
});
test("an agreed day the plan already moved past is not repeated", () => assert.deepEqual(sec({ clientDate: "2026-11-30", lastOut: ago(100) }), []));
test("no plan: 2, 5, 10 days after the proposal", () => {
  assert.deepEqual(sec({ status: "sent", hasPlan: false, followUpAt: null, planNext: null, sentAt: ago(50), lastIn: null, lastOut: ago(50), lastActivity: ago(50) }), ["followup"]);
  assert.deepEqual(sec({ status: "sent", hasPlan: false, followUpAt: null, planNext: null, sentAt: ago(30), lastIn: null, lastOut: ago(30), lastActivity: ago(30) }), []);
});
test("one client, one line: the highest section wins, same email owned by the newest card", () => {
  assert.deepEqual(sec({ lastIn: ago(30), lastOut: ago(40), followUpAt: ago(1), budget: null, lastCall: null }), ["reply"]);
  const l = buildItems([f({ id: "old", createdAt: ago(900), lastIn: ago(30), lastOut: ago(40) }), f({ id: "new", createdAt: ago(100), lastIn: ago(30), lastOut: ago(40) })], [], {}, NOW);
  assert.deepEqual(l.map((i) => i.requestId), ["new"]);
});
test("dust: 7 days without a plan; a planned touch is waiting, not dust; missing basics", () => {
  assert.deepEqual(sec({ planNext: null, hasPlan: false, followUpAt: null, lastActivity: ago(24 * 8), lastOut: ago(24 * 8), lastIn: ago(24 * 9) }), ["dust"]);
  assert.deepEqual(sec({ lastActivity: ago(24 * 8) }), []);
  assert.match(run({ budget: "TBC" })[0].why, /budget/);
  assert.deepEqual(missingBasics({ budget: "Not stated", guests: null, datesFrom: null }), ["budget", "ημερομηνίες", "άτομα"]);
});
test("done hides it until something new happens; snooze ends; it does not slide to a lower section that day", () => {
  const i = run({ lastIn: ago(30), lastOut: ago(40), budget: null })[0];
  const done = { [i.key]: { sig: i.sig, at: ago(0) } };
  assert.deepEqual(sec({ lastIn: ago(30), lastOut: ago(40), budget: null }, done), []);
  assert.deepEqual(sec({ lastIn: ago(2), lastOut: ago(40) }, done), ["reply"]);
  assert.equal(isDone({ key: "k", sig: "s", snoozeDays: 3 }, { k: { sig: "s", at: ago(24 * 4) } }, NOW), false);
});
test("suppliers: four business hours, nights and weekends do not count", () => {
  assert.equal(businessHours(Date.parse("2026-12-04T15:00:00Z"), Date.parse("2026-12-07T08:00:00Z")), 2); // Fri 17:00 to Mon 10:00
  const s = (h: number) => sec({ suppliers: [{ email: "x@y.gr", at: ago(h), replied: false, pending: [] }] });
  assert.deepEqual(s(16), []); // since 16:30 the day before: 1.5 business hours
  assert.deepEqual(s(26), ["supplier"]);
  assert.deepEqual(sec({ suppliers: [{ email: "x@y.gr", at: ago(60), replied: true, pending: [{ id: "m", at: ago(2) }] }] }), ["supplier"]);
});
test("deadlines: option in 3 days, not in 4", () => {
  assert.deepEqual(sec({ optionExpires: "2026-12-06" }), ["deadline"]);
  assert.deepEqual(sec({ optionExpires: "2026-12-07" }), []);
});
const won: WonFact = { id: "w", client: "Mr. Won", ref: "GY1", vessel: "X", from: "2027-07-10", to: "2027-07-17", payment: "deposit_paid", notes: "Commission EUR 1 paid. Second instalment EUR 16,435 due 10 Dec 2026.", docs: [{ type: "contract", name: "A_fully_signed.pdf" }], whiteLabel: false, isAgent: false };
test("won: contract balance date first, else embarkation minus 45; commission; review window", () => {
  assert.deepEqual(balanceDue(won), { day: "2026-12-10", source: "contract" });
  assert.deepEqual(balanceDue({ notes: "", from: "2027-07-10" }), { day: "2027-05-26", source: "estimate" });
  assert.equal(wonItems(won, NOW).length, 1);
  assert.match(wonItems({ ...won, notes: "" }, NOW)[0].why, /προμήθειας/);
  const ended = { ...won, payment: "settled", from: "2026-11-21", to: "2026-11-28" };
  assert.match(wonItems(ended, NOW)[0].action, /πρώτα Google, μετά Trustpilot/);
  assert.equal(wonItems({ ...ended, whiteLabel: true }, NOW).length, 0);
});
test("call window: inside 09-22 Athens and the client's day", () => {
  assert.deepEqual(callWindow("America/New_York", NOW), { athens: "17:00-19:00", client: "10:00-12:00" });
  assert.equal(callWindow("Australia/Sydney", NOW)?.client, "18:00-20:00");
  assert.equal(callWindow("Australia/Sydney", Date.parse("2026-12-03T12:00:00Z")), null);
  const la = callWindow("America/Los_Angeles", NOW)!; assert.equal(la.athens, "20:00-22:00");
});
test("the Athens clock picks the email, summer and winter", () => {
  assert.equal(slotFor(Date.parse("2026-12-03T06:30:00Z")), "morning"); assert.equal(slotFor(Date.parse("2026-12-03T05:30:00Z")), null);
  assert.equal(slotFor(Date.parse("2027-07-03T05:30:00Z")), "morning"); assert.equal(slotFor(Date.parse("2027-07-03T06:30:00Z")), null);
  assert.equal(slotFor(Date.parse("2026-12-03T16:00:00Z")), "evening"); assert.equal(slotFor(Date.parse("2026-12-03T15:00:00Z")), null);
  assert.equal(slotFor(Date.parse("2027-07-03T15:00:00Z")), "evening"); assert.equal(slotFor(Date.parse("2027-07-03T05:10:00Z")), "draft");
  for (const d of ["2027-03-28", "2026-10-25"]) { // the two clock-change Sundays: exactly one of each
    const at = (hm: string[]) => hm.map((x) => slotFor(Date.parse(`${d}T${x}:00Z`)));
    assert.equal(at(["05:30", "06:30"]).filter((x) => x === "morning").length, 1);
    assert.equal(at(["15:00", "16:00"]).filter((x) => x === "evening").length, 1);
  }
  assert.equal(athensDay(NOW), "2026-12-03");
});
test("the automatic acknowledgement is not George's answer, his reply to it is", () => {
  assert.equal(isAutoOutbound("Your charter inquiry has reached me"), true);
  assert.equal(isAutoOutbound("Your enquiry is with George"), true);
  assert.equal(isAutoOutbound("Re: Your charter inquiry has reached me"), false);
  assert.equal(isAutoOutbound("Your Tailor Made Proposal"), false);
});
test("the reader may only quote real words, on the right side", () => {
  const items = [
    { ts: ago(50), channel: "email" as const, direction: "in" as const, author: "C", text: "Before we schedule a call, could you confirm the dates?" },
    { ts: ago(40), channel: "email" as const, direction: "out" as const, author: "G", text: "I will check with the owner and come back to you." },
  ];
  const r = checkRead({ wants_call: { quote: "Before we schedule a call" }, will_revert: { quote: "we will let you know very soon" }, promises: [{ quote: "I will check with the owner", what_el: "να ρωτήσεις τον owner", due: null }, { quote: "I will send photos tomorrow", what_el: "x" }], talking_points_el: ["η Θrea", "τηλέφωνο +1 305 555 0000", "οι ημερομηνίες"] }, items, "2026-12-03");
  assert.ok(r.wantsCall); assert.equal(r.willRevert, null); assert.equal(r.promises.length, 1); assert.equal(r.promises[0].due, "2026-12-02");
  assert.deepEqual(r.talkingEl, ["οι ημερομηνίες"]);
});
test("email: subject carries counts only, evening shows sections 1 and 2, all clear line, no em dash", () => {
  const items = buildItems([f({ lastIn: ago(30), lastOut: ago(40) }), f({ id: "b", email: "b@x", budget: null })], [], {}, NOW);
  assert.equal(subjectFor(items, NOW), "Helm · Πέμπτη 3/12 · 1 απάντηση, 0 τηλέφωνα, 0 follow-ups");
  const foot = { whatsappAt: ago(1), whatsappFresh: true, blind: [] as string[], supplierErrors: 0, quiet: 0 };
  const ev = render(items, foot, NOW, "evening");
  assert.ok(!ev.text.includes("ΣΚΟΝΙΖΟΝΤΑΙ")); assert.ok(ev.text.includes("ΑΠΑΝΤΑ ΤΩΡΑ"));
  assert.ok(render([], foot, NOW, "evening").text.startsWith("Όλα καθαρά για σήμερα."));
  assert.ok(!render([], { ...foot, blind: ["X"] }, NOW, "evening").text.includes("Όλα καθαρά"));
  assert.ok(!/[—–]/.test(render(items, foot, NOW, "morning").html));
});

test("yacht in mind: one line under the request until a proposal leaves", () => {
  const p = { status: "new", lastIn: null, lastOut: null, everOut: false, lastCall: null, sentAt: null, proposalSent: false, yachtInMind: "Lagoon 50" };
  assert.equal(run(p)[0].note, "Ο πελάτης έχει στο μυαλό του: Lagoon 50. Τσέκαρέ το με τον owner.");
  assert.equal(run({ ...p, yachtInMind: null })[0].note, undefined);
  assert.equal(run({ ...p, proposalSent: true })[0].note, undefined);
  const two = run({ ...p, optionExpires: "2026-12-04" });
  assert.ok(two.length > 1); assert.equal(two.filter((i) => i.note).length, 1);
  assert.match(render(run(p), { whatsappAt: null, whatsappFresh: false, blind: [], supplierErrors: 0, quiet: 0 }, NOW, "morning").text, /Lagoon 50\. Τσέκαρέ/);
});
test("yacht in mind is escaped in the email", () => {
  const h = render(run({ status: "new", lastIn: null, lastOut: null, everOut: false, lastCall: null, proposalSent: false, yachtInMind: "<b>x</b>" }), { whatsappAt: null, whatsappFresh: false, blind: [], supplierErrors: 0, quiet: 0 }, NOW, "morning").html;
  assert.ok(h.includes("&lt;b&gt;x") && !h.includes("<b>x"));
});
test("call: ask if they compare, when the proposal is out and they are silent or will revert", () => {
  const ask = "Ρώτα αν συγκρίνει με άλλο σκάφος.";
  assert.equal(run({ lastIn: ago(100), read: { ...EMPTY_READ, needsReply: false, willRevert: { at: ago(100) } } })[0].note, ask);
  assert.equal(run({ views: 6, viewsLast72h: 3, lastView: ago(5), lastIn: ago(200), lastOut: ago(90) })[0].note, ask);
  assert.equal(run({ lastCall: null })[0].note, ask); // our word last, 90 h ago
  assert.equal(run({ lastCall: null, lastOut: ago(20) })[0].note, undefined); // we wrote yesterday
  assert.equal(run({ read: { ...EMPTY_READ, wantsCall: { at: ago(48) } } })[0].note, undefined); // asked for a call: not silent
  assert.equal(run({ lastCall: null, proposalSent: false })[0].note, undefined);
});
