# EasySwapNow × Relay
## Joint technical review | 17 December 2026

We want to confirm that our single-use deposit flow assigns funds to the intended recipient and refund address, follows a replacement request through settlement, and handles failures without encouraging a second deposit.

**Start with [the review questions](review/Questions.md).** Please mark each item confirmed, change required, or needs a joint test. For any change, a sample payload or field name would help us reproduce it.

### Run locally

Use Node.js 22 or newer and npm. From the extracted project directory run

~~~sh
npm install
npm start
npm test
~~~

The ZIP excludes node_modules and package-lock.json. Project .npmrc disables lockfile generation. Transitive versions may vary between installations. Run npm install once to download dependencies. npm start runs the offline demo and exits. npm test runs the full suite. Tests run locally with synthetic HTTP responses. No API key, wallet, server, .env file, or transfer is needed. Never send funds to any address in this package. The production adapter contains static preview addresses. The demo prints outgoing request shapes, including those constants, and uses a deliberately invalid deposit address.

Expected result is six passing tests. The demo runs two of them. Look for local ID **original**, replacement Relay ID **reissued**, and final state **finished**. The synthetic amounts illustrate decimal conversion only.

### What is included

| File | What to inspect |
| --- | --- |
| [Relay adapter](src/providers/relay.js) | Exact application source for discovery, estimates, deposit creation, retries, status lookup and amount conversion |
| [Exchange store](src/store/exchangeStore.js) | Exact file-backed persistence code. The demo runs a copy in a temporary directory |
| [Application excerpts](review/Application.md) | Selected backend routes, frontend payload, refund field, tracking and polling logic with original line numbers |
| [Existing tests](test/relay.test.js) | Application regression tests |
| [Review scenarios](test/flow.test.js) | Additional synthetic deposit, replacement request, settlement, refund and outage cases |
| [Offline defaults](offline.cjs) | Review-only preload that clears inherited credentials and points the client at loopback before mocks run |

The package isolates the Relay integration. It excludes the full web application, other provider implementations, deployment configuration, installed dependencies and customer records. The demo exercises the provider directly. It does not boot Express, render React, verify a funded transfer, or establish live API compatibility.

### Request flow

1. Discovery caches GET /chains and three POST /currencies/v2 queries for five minutes. The client requests verified deposit-address assets with an unfiltered query plus BTC and ETH symbol queries, each limited to 100 results. It accepts EVM, SVM and BVM entries, and excludes ambiguous ticker/network keys. Pair availability is provisional until a quote succeeds.
2. POST /api/estimate requests POST /quote/v3 with EXACT_INPUT and strict deposits. The application returns estimated amounts and USD values. Preview addresses are used for missing fields. The estimate response excludes the deposit address.
3. POST /api/exchange requires a recipient and refund address. A fresh quote supplies the strict deposit address. The original requestId becomes the local order ID. The user sends funds manually. The UI explains that pricing occurs on deposit.
4. GET /api/exchange/:id triggers status refresh while the page is open. GET /intents/status/v3 uses the active Relay ID. If waiting, GET /requests/v3 searches by deposit address. A replacement may update relay.requestId while the original order URL remains stable.
5. Terminal states stop frontend polling. The backend stores transaction hashes and error fields. The displayed amountTo originates from the quote and is not reconciled to the final fill in this snapshot.

### Status interpretation in this snapshot

| Relay response | Local state |
| --- | --- |
| waiting or unrecognized | waiting |
| depositing | confirming |
| pending or failure without refundFailReason | exchanging |
| submitted or success without an outbound hash | sending |
| success with an outbound hash | finished |
| refund | refunded |
| failure with refundFailReason | failed |
| Request error | Preserve prior state and record statusError |

### Configuration boundary

The application reads RELAY_API_KEY on the backend and uses the x-api-key header. Defaults are RELAY_API_BASE_URL=https://api.relay.link, RELAY_TIMEOUT_MS=30000 and RELAY_CURRENCY_CACHE_MS=300000. The unmodified adapter defaults to mainnet outside the review scripts. Use the supplied npm scripts for this review.

Reference links include the [Relay API overview](https://docs.relay.link/references/api/overview) and [deposit address guide](https://docs.relay.link/features/deposit-addresses).


### Dependency difference

The review package pins Axios 1.22.0 after npm audit flagged the original dependency versions. The application snapshot used Axios 1.16.0. The Relay adapter source is unchanged.

