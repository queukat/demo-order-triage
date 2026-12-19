"use strict";

const crmCsv = `account_id,company,alias
C-104,Northstar Supplies,Northstar
 c104 ,Northstar Supplies,Northstar
C-203,Northstar Retail,Northstar
C-310,Owl Studio,Owl
C-412,Arc Workshop,Arc`;

const orderFeed = [
  { ref: "ns1042", account: "c104", item: "Desk lamp", quantity: 2, dispatch_date: "2026-12-18" },
  { ref: "NS-2048", account: "C-203", item: "Shelf bracket", quantity: 4, dispatch_date: null },
  { ref: "OWL-501", account: "C-310", item: "Pendant light", quantity: 1, dispatch_date: "2026-12-17" },
  { ref: "ARC-313", account: "C-412", item: "Work mat", quantity: 3, dispatch_date: "2026-12-19" },
  { ref: "ARC-914", account: "C-412", item: "Tool tray", quantity: 1, dispatch_date: "2026-12-21" },
];

const examples = {
  ambiguous: "Hi, this is Northstar. Could you confirm when our order will dispatch?",
  matched: "Hi, this is Northstar. Could you confirm the dispatch date for NS-1042?",
  missing: "Hi, this is Northstar Retail. Do you have a dispatch date for NS-2048?",
};

const caseIds = { ambiguous: "REQ-01", matched: "REQ-02", missing: "REQ-03" };
const customerReply = "Thanks for checking. The order number is NS-1042.";
const storageKey = "order-triage-cases-v1";

function canonicalId(value) {
  const clean = value.trim().toUpperCase().replace(/[^A-Z\d]/g, "");
  return clean.replace(/^([A-Z]+)(\d+)$/, "$1-$2");
}

function readCrmFixture(csv) {
  // The synthetic fixture has only unquoted fields and no embedded commas.
  return csv.trim().split(/\r?\n/).slice(1).map((line, index) => {
    const [id, company, alias] = line.split(",").map((cell) => cell.trim());
    return { id: canonicalId(id), company, alias, row: index + 1 };
  });
}

function joinSources(csv, feed) {
  const accounts = new Map();
  const crm = readCrmFixture(csv);
  for (const { id, company, alias, row } of crm) {
    const existing = accounts.get(id);
    if (existing) {
      existing.rows.push(row);
      if (existing.company !== company || existing.alias !== alias) existing.conflict = true;
    } else {
      accounts.set(id, { id, company, alias, rows: [row], conflict: false });
    }
  }

  return {
    mergedCrmRows: crm.length - accounts.size,
    orders: feed.map(({ ref, account, item, quantity, dispatch_date }, index) => {
      const accountId = canonicalId(account);
      return {
        id: canonicalId(ref),
        accountId,
        customer: accounts.get(accountId) ?? null,
        item,
        quantity,
        dispatchDate: dispatch_date,
        sourceRow: index + 1,
      };
    }),
  };
}

function displayDate(value) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(value));
}

function displayItem({ item, quantity }) {
  return `${quantity} × ${item}`;
}

function triage(message, orders) {
  const refs = [...new Set((message.match(/\b[A-Z]{2,8}-\d{3,6}\b/gi) ?? []).map(canonicalId))];
  const words = ` ${message.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const mentions = (label) => words.includes(` ${label.toLowerCase()} `);
  const fullNameMatches = orders.filter(({ customer }) => customer && mentions(customer.company));
  const nameMatches = fullNameMatches.length ? fullNameMatches :
    orders.filter(({ customer }) => customer && mentions(customer.alias));

  if (refs.length > 1) {
    return { state: "review", title: "The email mentions multiple orders",
      reason: "Confirm which order the customer wants before drafting a reply.",
      candidates: orders.filter(({ id }) => refs.includes(id)) };
  }

  const candidates = refs.length ? orders.filter(({ id }) => id === refs[0]) : nameMatches;
  if (candidates.length !== 1 || !refs.length) {
    const title = candidates.length > 1 ? `${candidates.length} possible orders` :
      candidates.length === 1 ? "Confirm the order reference" : "No confirmed order";
    return { state: "review", title,
      reason: refs.length ? "Check this order reference in the source system." :
        "A company name alone is insufficient. Add the order reference to continue.",
      candidates };
  }

  const [order] = candidates;
  if (!order.customer || order.customer.conflict ||
      (nameMatches.length && !nameMatches.some(({ accountId }) => accountId === order.accountId))) {
    return { state: "review", title: "Verify the customer account",
      reason: "The order reference and available CRM details do not establish a consistent match.",
      candidates };
  }
  if (!order.dispatchDate) {
    return { state: "review", title: "Order found. Dispatch date missing.",
      reason: "Ask the fulfilment team for a date. The order system returned an empty value.",
      candidates, matchedOrder: order };
  }

  return { state: "ready", title: "Order and customer matched",
    reason: "The order reference matches the order system and its account ID resolves in CRM.",
    candidates, matchedOrder: order,
    reply: `Hi, order ${order.id} (${displayItem(order)}) is scheduled to dispatch on ${displayDate(order.dispatchDate)}.\nThanks!` };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function freshCases() {
  return Object.fromEntries(Object.entries(examples).map(([key, email]) => {
    const id = caseIds[key];
    const source = `Customer email · ${id}-A`;
    return [key, {
      id, email, source, linkedOrderId: null, status: "open",
      history: [{ title: "Request received", source, message: email }],
    }];
  }));
}

function changeCase(record, action, orders) {
  if (action.type === "reply") {
    if (record.status !== "open" || record.source !== `Customer email · ${record.id}-A`) return record;
    const source = `Customer follow-up · ${record.id}-B`;
    const previous = triage(record.email, orders).candidates.map(({ id }) => id).join(", ");
    return { ...record, email: `${record.email}\n\n${customerReply}`, source,
      history: [...record.history, { title: "Customer supplied the order number", source, message: customerReply,
        detail: previous ? `Previous candidates: ${previous}` : null }] };
  }
  if (action.type === "edit") {
    if (action.email === record.email) return record;
    const source = "Email edited in the demo";
    const title = record.status === "open" ? "Email updated" : "Request reopened after email edit";
    return { ...record, email: action.email, source, status: "open", linkedOrderId: null,
      history: [...record.history, { title, source, message: action.email }] };
  }

  if (record.status !== "open") return record;
  const outcome = triage(record.email, orders);
  const order = outcome.matchedOrder;
  if (!order) return record;
  const evidence = `${record.source} · CRM rows ${order.customer.rows.join(", ")} · order row ${order.sourceRow}`;
  if (action.type === "approve" && outcome.state === "ready") {
    return { ...record, linkedOrderId: order.id, status: "approved",
      history: [...record.history, { title: `Linked to ${order.id} · draft approved`, source: evidence, message: outcome.reply }] };
  }
  if (action.type === "request-date" && !order.dispatchDate) {
    return { ...record, linkedOrderId: order.id, status: "waiting",
      history: [...record.history, { title: `Dispatch date requested for ${order.id}`, source: evidence,
        message: `To Fulfilment (demo): Please confirm the dispatch date for ${order.id}, ${displayItem(order)}.` }] };
  }
  return record;
}

function loadCases() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && Object.keys(caseIds).every((key) => saved[key]?.id === caseIds[key])) return saved;
  } catch {
    // Some browsers disable local storage for files opened from disk.
  }
  return freshCases();
}

function setupSourceTabs() {
  const tabList = document.querySelector(".source-flow");
  const tabs = [...tabList.querySelectorAll('[role="tab"]')];

  function selectTab(active) {
    for (const tab of tabs) {
      const selected = tab === active;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
    }
  }

  for (const tab of tabs) tab.addEventListener("click", () => selectTab(tab));

  tabList.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    if (index === -1) return;
    let next;
    switch (event.key) {
      case "ArrowRight": next = tabs[(index + 1) % tabs.length]; break;
      case "ArrowLeft": next = tabs[(index - 1 + tabs.length) % tabs.length]; break;
      case "Home": next = tabs[0]; break;
      case "End": next = tabs[tabs.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    selectTab(next);
    next.focus({ preventScroll: true });
  });
}

function startDemo() {
  const { orders, mergedCrmRows } = joinSources(crmCsv, orderFeed);
  const form = document.getElementById("request-form");
  const request = document.getElementById("request");
  const status = document.getElementById("decision-status");
  const result = document.getElementById("result");
  const guideTitle = document.getElementById("guide-title");
  const guideText = document.getElementById("guide-text");
  const insertReference = document.getElementById("insert-reference");
  const insertReferenceLabel = document.getElementById("insert-reference-label");
  const runTriage = document.getElementById("run-triage");
  const preview = document.getElementById("guide-preview");
  const guideReply = document.getElementById("guide-reply");
  const exampleButtons = [...document.querySelectorAll("[data-case]")];
  const cases = loadCases();
  let selected = "ambiguous";
  let nextAction = null;

  const missingDates = orders.filter(({ dispatchDate }) => !dispatchDate).length;
  document.getElementById("quality-summary").textContent =
    `${mergedCrmRows} duplicate CRM row merged · ${missingDates} missing dispatch date flagged`;
  document.getElementById("raw-crm").textContent = crmCsv;
  document.getElementById("raw-orders").textContent = JSON.stringify(orderFeed, null, 2);
  function renderOrders() {
    document.getElementById("unified-rows").innerHTML = orders.map((order) => `
    <tr>
      <td class="order-id">${escapeHtml(order.id)}</td>
      <td class="order-id">${escapeHtml(order.accountId)}</td>
      <td>${escapeHtml(order.customer?.company ?? "Unknown")}</td>
      <td>${escapeHtml(displayItem(order))}</td>
      <td>${order.dispatchDate ? escapeHtml(order.dispatchDate) : '<span class="missing-value">Missing</span>'}</td>
      <td>${Object.values(cases).filter((record) => record.linkedOrderId === order.id)
        .map((record) => `<span class="linked-request">${escapeHtml(record.id)} · ${record.status === "waiting" ? "Date requested" : "Approved"}</span>`)
        .join("\n") || "—"}</td>
      <td>CRM ${escapeHtml(order.customer?.rows.join(", ") ?? "—")} · Orders ${order.sourceRow}</td>
    </tr>`).join("");
  }

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(cases));
    } catch {
      // The selected example still works until the tab is reloaded.
    }
  }

  function guide(title, description, action = null, label = "", reply = "") {
    nextAction = action;
    guideTitle.textContent = title;
    guideText.textContent = description;
    insertReference.hidden = action === null;
    insertReference.setAttribute("aria-disabled", String(action === "done"));
    insertReferenceLabel.textContent = label;
    preview.hidden = !reply;
    if (!reply) preview.open = false;
    guideReply.textContent = reply;
  }

  function renderHistory(record) {
    document.getElementById("case-history").innerHTML = record.history.map((entry) => `
      <li>
        <strong>${escapeHtml(entry.title)}</strong>
        <span>${escapeHtml(entry.source)}</span>
        ${entry.detail ? `<span>${escapeHtml(entry.detail)}</span>` : ""}
        <details><summary>View message</summary><p>${escapeHtml(entry.message)}</p></details>
      </li>`).join("");
  }

  function stage(record, outcome) {
    if (record.status === "approved") return "Linked · approved";
    if (record.status === "waiting") return "Waiting for date";
    if (outcome.state === "ready") return "Ready to link";
    return outcome.matchedOrder ? "Date missing" : "Needs review";
  }

  function render() {
    const record = cases[selected];
    const outcome = triage(record.email, orders);
    const { matchedOrder, reply } = outcome;
    status.textContent = stage(record, outcome);
    status.classList.toggle("ready", record.status === "approved" || outcome.state === "ready");
    status.classList.remove("pending");
    for (const button of exampleButtons) {
      const example = cases[button.dataset.case];
      button.setAttribute("aria-pressed", String(button.dataset.case === selected));
      button.querySelector("span").textContent = stage(example, triage(example.email, orders));
    }
    result.innerHTML = `
      <h3 class="decision-title">${escapeHtml(record.linkedOrderId ? `${record.id} linked to ${record.linkedOrderId}` : outcome.title)}</h3>
      <p class="decision-reason">${escapeHtml(record.status === "waiting" ?
        "The order is linked. The request stays open while Fulfilment checks the dispatch date." : outcome.reason)}</p>
      ${matchedOrder ? `<p class="matched-item"><span>Item in ${escapeHtml(matchedOrder.id)}</span><strong>${escapeHtml(displayItem(matchedOrder))}</strong></p>` : ""}
      ${outcome.candidates.length ? `<ul class="candidate-list">${outcome.candidates.map((order) => `
        <li><details>
          <summary>
            <strong>${escapeHtml(order.customer?.company ?? "Unknown account")}</strong>
            <span class="order-id">${escapeHtml(order.id)}</span>
            <svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </summary>
          <p>${escapeHtml(displayItem(order))}<br>
            ${order.dispatchDate ? `Dispatch ${escapeHtml(order.dispatchDate)}` : "Dispatch date missing"}<br>
            Account ${escapeHtml(order.accountId)} · CRM rows ${escapeHtml(order.customer?.rows.join(", ") ?? "—")} · Order row ${order.sourceRow}</p>
        </details></li>`).join("")}</ul>` : ""}
      ${reply ? `<blockquote class="reply">${escapeHtml(reply)}</blockquote>` : ""}`;
    renderHistory(record);
    renderOrders();
    runTriage.classList.remove("is-next");

    if (record.status === "approved") {
      guide(`Linked to ${record.linkedOrderId}`, `${displayItem(matchedOrder)} · The draft is approved and the link is recorded in the request history.`, "done", "Linked and approved");
    } else if (record.status === "waiting") {
      guide("Waiting for a dispatch date", `${displayItem(matchedOrder)} · ${record.linkedOrderId} is linked. The request to Fulfilment is in the history.`, "done", "Date request logged");
    } else if (selected === "ambiguous" && record.email === examples.ambiguous && record.source === `Customer email · ${record.id}-A`) {
      guide("Two customers match this email", "Use the sample customer reply to supply the order number NS-1042. The original email stays in the history.", "reply", "Use customer reply");
    } else if (outcome.state === "ready") {
      guide(`Order ${matchedOrder.id} found`, `${displayItem(matchedOrder)} · Dispatch ${displayDate(matchedOrder.dispatchDate)}. Review the reply before linking this request.`, "approve", "Approve and link", reply);
    } else if (matchedOrder) {
      guide("Ask Fulfilment for a date", `${displayItem(matchedOrder)} · Order ${matchedOrder.id} has no dispatch date. Log a request and leave this case open.`, "request-date", "Request dispatch date");
    } else {
      guide("Check why this needs review", "See the reason in Decision. Open an order to see the source rows used for the match.");
    }
  }

  function selectExample(key) {
    selected = key;
    request.value = cases[key].email;
    render();
  }

  request.addEventListener("input", () => {
    guide("Run the updated email", "Choose Run triage below the email to refresh the decision.");
    status.textContent = "Run triage again";
    status.classList.remove("ready");
    status.classList.add("pending");
    runTriage.classList.add("is-next");
  });

  for (const button of exampleButtons) button.addEventListener("click", () => selectExample(button.dataset.case));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    cases[selected] = changeCase(cases[selected], { type: "edit", email: request.value.trim() }, orders);
    persist();
    selectExample(selected);
  });
  insertReference.addEventListener("click", () => {
    if (!nextAction || nextAction === "done") return;
    cases[selected] = changeCase(cases[selected], { type: nextAction }, orders);
    persist();
    selectExample(selected);
  });
  document.getElementById("reset-case").addEventListener("click", () => {
    cases[selected] = freshCases()[selected];
    persist();
    selectExample(selected);
  });
  setupSourceTabs();
  selectExample("ambiguous");
}

if (typeof document !== "undefined") startDemo();
if (typeof module !== "undefined") module.exports = { crmCsv, orderFeed, examples, joinSources, triage, freshCases, changeCase };
