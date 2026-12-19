# Order Triage

[![Live Demo](https://img.shields.io/badge/Live%20Demo-yar--order--triage.pages.dev-F38020?style=flat-square&logo=cloudflarepages&logoColor=white)](https://yar-order-triage.pages.dev/)
[![Runtime](https://img.shields.io/badge/JavaScript-Vanilla%20ES-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](triage.js)
[![Tests](https://img.shields.io/badge/Tests-8%20passing-2EA043?style=flat-square&logo=node.js&logoColor=white)](triage.test.cjs)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0969DA?style=flat-square)](#run-locally)

An interactive data reconciliation and human-in-the-loop (HITL) triage prototype that joins heterogeneous CRM and order-management records to resolve ambiguous customer requests without silent errors or hallucinated dates.

**[Try the Live Demo](https://yar-order-triage.pages.dev/)**

## Architecture & Key Features

```
Customer Email ──▶ Deterministic Matcher ──┬── Exact order ID + dispatch date ──▶ Draft Reply (Approve & Link)
                         │                 ├── Ambiguous alias (2 accounts)     ──▶ Request Clarification
                         ▼                 └── Missing dispatch date            ──▶ Escalate to Fulfilment
                 Unified Order Table
            (CRM CSV Export + Order JSON)
```

- **Heterogeneous Source Normalization:** Joins a 5-row CRM CSV export (where two distinct accounts share the short name *"Northstar"*) with a 5-record Order System JSON feed using mismatched key schemas, preserving source row provenance.
- **Ambiguity Guardrails:** When a customer email only mentions *"Northstar"*, the matcher refuses to guess between two matching accounts and prompts for clarification instead of drafting a wrong reply.
- **Missing-Field Preservation:** Blank dispatch dates are preserved as `null` rather than imputed; the workflow routes to fulfilment (`Waiting for date`) without approving a customer reply.
- **Independent Case State:** Each scenario maintains isolated state and decision history in browser `localStorage` with per-case reset.

## Walkthrough

1. **Two matches:** Two accounts match *"Northstar"*. Click **Use customer reply** to supply the order reference, resolve to a single order with item, quantity, and date, and click **Approve and link**.
2. **Order found:** The incoming email already contains a valid order number. Review the matched record and approve/link the draft directly.
3. **Missing date:** Order and item match, but the dispatch date is empty. Click **Request dispatch date** to log a fulfilment request while keeping the status at **Waiting for date**.

Use **CRM export**, **Order system**, and **Unified orders** tabs below the workspace to inspect raw source rows, normalized keys, and linked requests.

## Run Locally

No build step or `npm install` is required.

```sh
# Option 1: Open index.html directly in your browser
# Option 2: Serve statically (recommended)
npx serve .
```

## Verification

```sh
node --test triage.test.cjs
```

8 behavior tests verify account-alias disambiguation, source provenance preservation, missing-date handling, multi-reference review gates, and independent case history.

## Project Structure

- [`index.html`](index.html) — Interactive triage workspace UI
- [`triage.js`](triage.js) — Source normalization, deterministic matching, and state management
- [`triage.test.cjs`](triage.test.cjs) — Node.js built-in test suite
- [`styles.css`](styles.css) — Layout and responsive styling
- [`functions/_middleware.js`](functions/_middleware.js) — Cloudflare Pages middleware
- [`wrangler.toml`](wrangler.toml) — Cloudflare Pages configuration
