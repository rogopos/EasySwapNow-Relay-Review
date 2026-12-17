# Questions for Relay engineering

## Decisions to resolve first

1. **Preview requests.** Our estimate path calls /quote/v3 with strict and useDepositAddress enabled, sometimes before either wallet is known. We use static placeholder addresses and discard the deposit instructions. Is there a supported preview method that avoids allocating addresses and still reflects deposit fees? Are there restricted placeholder addresses on Bitcoin or Solana?
2. **Refund ownership.** We set user and refundTo to the source-network refund address and omit recoveryAddress. The actual sender can be an exchange or another wallet. Is this valid for each supported VM? What should happen when a refund is too small, a second deposit arrives, or the wrong asset is sent?
3. **Replacement requests.** While waiting, we look up requests by deposit address and select the first active strict match, ignoring superseded entries and duplicate children. Is the active request always on the first page? Which fields should determine the authoritative ID when several candidates match or the original ID returns 404?
4. **Settlement.** We require success and a destination hash before marking an order finished. Which fields provide the actual received amount, currency and fees after repricing? Can success legitimately lack a hash? Which refundFailReason values require manual intervention, and what should the customer see?
5. **Retries.** The HTTP client permits two retries for network errors, 429 and server failures, including some POST requests. Does Relay support an idempotency key for strict quotes? What is the recommended recovery sequence if a response is lost after an address was issued?

## Integration details

6. **Pricing and limits.** We convert 1% to slippageTolerance "100". How does that apply to an exact-input deposit priced at arrival? Is there a supported source for route minimums, maximums and deposit lifetime? Our range endpoint currently returns null bounds.
7. **Coverage.** Does depositAddressOnly constrain both supported origins and destinations? Which pagination or filtering strategy should replace the three capped catalog queries? Which address checks are required for EVM, Bitcoin and Solana?
8. **Polling.** An open order page polls every five seconds and can refresh on focus. Waiting orders may trigger two lookups. What quotas, backoff, webhook or subscription options apply to this integration?

## EasySwapNow follow-up items

- Validate addresses against their selected networks. The current common parser checks formats only. Add chain-specific negative tests and ensure no preview address can be presented as payment instructions.
- Verify that the fresh quote still matches the user's intended amount and disclose any material repricing before funding. Reconcile the settled amount separately from the estimate.
- Review unknown states, delayed indexing, duplicate submissions and concurrent polling. File storage and browser-driven refresh do not provide durable background reconciliation.
- Exercise Bitcoin and Solana with Relay-approved fixtures. The included full-flow simulation covers ETH on Ethereum to USDC on Base. It does not simulate all networks.

## Suggested joint test session

| Scenario | Evidence to compare |
| --- | --- |
| Normal strict deposit and changed input amount | Quote ID, indexed amount, actual output, USD fees and destination hash |
| Reissued ID plus a duplicate deposit | Stable local order, canonical request, duplicate refund association |
| Temporary failure then retry or refund | State sequence, terminal reason, source refund hash and support escalation |
| Lost create response or delayed status | Backoff, address reuse policy and recovery without a second payment |

Use synthetic fixtures or an agreed test environment. Share only redacted identifiers through an agreed private channel. Record decisions, owner and follow-up date for each unresolved item.
