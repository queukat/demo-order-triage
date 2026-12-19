const { test } = require("node:test");
const assert = require("node:assert/strict");
const { crmCsv, orderFeed, examples, joinSources, triage, freshCases, changeCase } = require("./triage.js");

const unified = joinSources(crmCsv, orderFeed);

test("joins distinct accounts, keeps source rows and preserves the missing date", () => {
  assert.equal(unified.mergedCrmRows, 1);
  assert.equal(unified.orders.length, 5);
  assert.deepEqual(unified.orders[0].customer.rows, [1, 2]);
  assert.equal(unified.orders[0].sourceRow, 1);
  assert.equal(unified.orders[1].dispatchDate, null);
});

test("stops when one company alias matches two accounts", () => {
  const outcome = triage(examples.ambiguous, unified.orders);
  assert.equal(outcome.state, "review");
  assert.deepEqual(outcome.candidates.map(({ id }) => id), ["NS-1042", "NS-2048"]);
  assert.equal(outcome.matchedOrder, undefined);
  assert.equal(outcome.reply, undefined);
});

test("attaching an order number to the same email produces a draft", () => {
  const outcome = triage(examples.ambiguous + " Order reference NS-1042.", unified.orders);
  assert.equal(outcome.state, "ready");
  assert.equal(outcome.matchedOrder.item, "Desk lamp");
  assert.equal(outcome.matchedOrder.quantity, 2);
  assert.match(outcome.reply, /NS-1042.*Desk lamp.*18 December 2026/);
});

test("an exact reference with a missing dispatch date still requires review", () => {
  const outcome = triage(examples.missing, unified.orders);
  assert.equal(outcome.state, "review");
  assert.match(outcome.title, /date missing/i);
  assert.equal(outcome.matchedOrder.item, "Shelf bracket");
  assert.equal(outcome.reply, undefined);
});

test("unknown references, conflicting account names and multiple references require review", () => {
  for (const message of [
    "Northstar asking about NS-9999",
    "Northstar Retail asking about NS-1042",
    "Please check NS-1042 and NS-2048",
  ]) {
    assert.equal(triage(message, unified.orders).state, "review", message);
  }
});

test("a sample reply resolves ambiguity, then approval links the request with its provenance", () => {
  const initial = freshCases().ambiguous;
  assert.equal(changeCase(initial, { type: "approve" }, unified.orders), initial);
  const clarified = changeCase(initial, { type: "reply" }, unified.orders);
  assert.equal(clarified.linkedOrderId, null);
  assert.equal(clarified.history[0].message, examples.ambiguous);
  assert.match(clarified.history[1].detail, /NS-1042, NS-2048/);
  const linked = changeCase(clarified, { type: "approve" }, unified.orders);
  assert.equal(linked.linkedOrderId, "NS-1042");
  assert.equal(linked.status, "approved");
  assert.match(linked.history[2].source, /REQ-01-B.*CRM rows 1, 2.*order row 1/);
  assert.equal(changeCase(linked, { type: "approve" }, unified.orders), linked);
});

test("a missing date records a fulfilment request without approving a reply", () => {
  const initial = freshCases().missing;
  assert.equal(changeCase(initial, { type: "approve" }, unified.orders), initial);
  const waiting = changeCase(initial, { type: "request-date" }, unified.orders);
  assert.equal(waiting.status, "waiting");
  assert.equal(waiting.linkedOrderId, "NS-2048");
  assert.match(waiting.history[1].message, /Fulfilment.*NS-2048/);
  assert.equal(triage(waiting.email, unified.orders).matchedOrder.dispatchDate, null);
});

test("different emails for the same order retain separate records and editing reopens a link", () => {
  const { matched, ambiguous } = freshCases();
  const approved = changeCase(matched, { type: "approve" }, unified.orders);
  assert.equal(approved.id, "REQ-02");
  assert.equal(ambiguous.linkedOrderId, null);
  const reopened = changeCase(approved, { type: "edit", email: examples.ambiguous }, unified.orders);
  assert.equal(reopened.status, "open");
  assert.equal(reopened.linkedOrderId, null);
  assert.match(reopened.history[1].title, /draft approved/);
  assert.match(reopened.history[2].title, /reopened/);
});
