# Application integration excerpts

Selected source lines from the review snapshot. These fragments supply call-site context and are not standalone modules. Line numbers refer to the full application.

## swap-backend/src/routes/swapRoutes.js

Lines 205 to 210

~~~js
    }

    const estimate = await getRelayEstimate(req.body);
    res.json({ success: true, data: estimate });
  })
);
~~~

Lines 258 to 271

~~~js
      return;
    }

    const range = await relay.getRange();

    res.json({
      success: true,
      data: {
        min: range.min,
        max: range.max,
        unlimitedMax: range.unlimitedMax,
      },
    });
  })
~~~

Lines 357 to 361

~~~js

    const estimate = await getRelayEstimate(req.body);
    res.json({ success: true, data: { ...estimate, available: !estimate.unavailable } });
  })
);
~~~

Lines 405 to 409

~~~js
    const exchange = await relay.createTransaction(payload);
    exchangeStore.saveExchange(exchange);
    res.status(201).json({ success: true, data: exchange });
  })
);
~~~

Lines 475 to 483

~~~js
router.get(
  "/exchange/:id",
  asyncHandler(async (req, res) => {
    const localExchange = exchangeStore.getExchange(req.params.id);

    if (["chainflip", "relay", "layerzero"].includes(localExchange?.provider)) {
      res.json({ success: true, data: await refreshDeposit(localExchange) });
      return;
    }
~~~

Lines 584 to 592

~~~js
router.get(
  "/cex/transaction/:id/status",
  asyncHandler(async (req, res) => {
    const existing = exchangeStore.getExchange(req.params.id);
    if (["chainflip", "relay", "layerzero"].includes(existing?.provider)) {
      const exchange = await refreshDeposit(existing);
      res.json({ success: true, data: { status: exchange.layerzero?.remoteStatus || exchange.relay?.status || exchange.chainflip?.remoteStatus || exchange.status, mappedStatus: exchange.status } });
      return;
    }
~~~

Lines 733 to 755

~~~js
async function refreshDeposit(current) {
  const provider = { relay, chainflip, layerzero }[current.provider];
  const next = await provider.refreshExchangeStatus(current);
  return next === current ? current : exchangeStore.updateExchange(current.id, (latest) => latest === current ? next : latest);
}

async function getRelayEstimate(payload) {
  try {
    const quote = await relay.quote(payload);
    return {
      provider: "relay", estimatedAmount: quote.amountTo, amountFrom: quote.amountFrom,
      amountTo: quote.amountTo, min: quote.min, max: quote.max, unlimitedMax: false,
      unavailable: false, ...await relay.getUsdValues({ quote }),
    };
  } catch (error) {
    if (![400, 403, 404, 422, 429, 502, 503].includes(error.status)) throw error;
    return {
      provider: "relay", estimatedAmount: "", amountFrom: String(payload.amount || ""),
      amountTo: "", fromUsd: 0, toUsd: 0, min: null, max: null, unlimitedMax: false, rateId: null,
      unavailable: true, message: error.message,
    };
  }
}
~~~

Lines 762 to 785

~~~js
async function getProviderCurrencies(provider) {
  const normalizedProvider = resolveProvider(provider);
  if (normalizedProvider === "baltex") return await baltex.getCurrencies();
  if (dexProviders[normalizedProvider]) return await dexProviders[normalizedProvider].getCurrencies();
  if (normalizedProvider === "rubic") return await rubic.getCurrencies();
  return await relay.getCurrencies();
}

async function getProviderPairMap(provider) {
  const normalizedProvider = resolveProvider(provider);
  if (normalizedProvider === "baltex") return await baltex.getPairMap();
  if (dexProviders[normalizedProvider]) return await dexProviders[normalizedProvider].getPairMap();
  if (normalizedProvider === "rubic") return await rubic.getPairMap();
  return await relay.getPairMap();
}

function resolveProvider(source = {}) {
  const rawValue = typeof source === "string" ? source : source.provider || source.mode || source.swapMode || source.type || "";
  const value = String(rawValue).trim().toLowerCase();

  if (value === "dex") return activeDexProvider;
  if (dexProviders[value]) return value;
  if (value === "rubic") return "rubic";
  return "relay";
~~~

## swap-frontend/src/hooks/useEstimate.ts

Lines 12 to 44

~~~ts
      return
    }

    let cancelled = false
    const requestMeta = {
      requestAmount: amount,
      requestFixed: fixed,
      requestReverse: reverse,
      requestMode: swapMode,
      requestSlippagePercent: slippagePercent,
    }

    const timeout = setTimeout(async () => {
      try {
        setLoading(true)

        const data = await getEstimate({
          from,
          to,
          amount,
          fixed: fixed,
          reverse: reverse,
          provider: swapMode,
          fromAddress,
          addressTo,
          slippagePercent,
        })

        if (data?.unavailable) {
          if (!cancelled) setEstimate({ ...data, ...requestMeta })
          return
        }

~~~

## swap-frontend/src/pages/SwapPage.tsx

Lines 126 to 138

~~~tsx
  const { estimate, loading } = useEstimate({
    slippagePercent,
    from,
    to,
    amount: selectedAmount,
    fixed: routeFixed,
    reverse: isReverse,
    mode: swapMode,
    fromAddress: isDexMode && EVM_NETWORKS.has(from?.network || "") ? connectedWalletAddress : undefined,
    addressTo: walletAddress,
  });

  useEffect(() => {
~~~

Lines 170 to 183

~~~tsx
  // Only EVM sources require a connected EVM wallet at create.
  const isTronSource = isDexMode && (sourceNetworkKey === "trx" || sourceNetworkKey === "tron");
  const needsRefundAddress = !isDexMode || isNativeDepositSource;
  const skipsEvmWalletAtCreate = needsRefundAddress || isSolanaSource || isTronSource;


  const canCreateExchange =
    (!loading && estimate?.requestSlippagePercent === slippagePercent) &&
    Boolean(from) &&
    Boolean(to) &&
    Boolean(walletAddress.trim()) &&
    (!needsRefundAddress || Boolean(refundAddress.trim())) &&
    (skipsEvmWalletAtCreate || Boolean(connectedWalletAddress)) &&
    isPositiveAmount(selectedAmount) &&
~~~

Lines 329 to 332

~~~tsx
    if (needsRefundAddress && !refundAddress.trim()) {
      setFormError(`Enter your ${sourceNetworkKey.toUpperCase()} source/refund address.`);
      return;
    }
~~~

Lines 355 to 374

~~~tsx
      const res = await createExchange({
        slippagePercent,
        provider: isDexMode ? from.provider || swapMode : swapMode,
        tickerFrom: from.ticker,
        networkFrom: from.network,
        tickerTo: to.ticker,
        networkTo: to.network,
        amount: isReverse ? receiveAmount : sendAmount,
        fixed: routeFixed,
        reverse: isReverse,
        customFee: null,
        addressTo: walletAddress.trim(),
        extraIdTo: extraIdTo.trim(),
        userRefundAddress: refundAddress.trim(),
        userRefundExtraId: refundExtraId.trim(),
        rateId: estimate?.rateId,
        fromAddress: sourceAddress,
      });

      navigate(`/exchange/${res.id}`);
~~~

Lines 415 to 420

~~~tsx
            </div>

            {!isDexMode && <p className="mt-3 text-sm font-semibold text-amber-300">Relay mainnet. Send funds only once to the deposit address.</p>}
            <SlippageControl value={slippagePercent} onChange={setSlippagePercent} />
            <div className="mt-6 space-y-4">
              <SwapAmountField
~~~

Lines 600 to 613

~~~tsx
              {needsRefundAddress && (
                <div className="mt-4 grid gap-2">
                  <label className="text-sm font-semibold text-[#A9B2C9]">
                    {sourceNetworkKey.toUpperCase()} source / refund address (required)
                  </label>
                  <SoftInput
                    addressField
                    value={refundAddress}
                    onChange={setRefundAddress}
                    placeholder={`Your ${sourceNetworkKey.toUpperCase()} wallet address`}
                  />
                  <p className="text-sm text-[#A9B2C9]">Use your sending-network address here. Your recipient address above stays on the receiving network.</p>
                </div>
              )}
~~~

Lines 665 to 669

~~~tsx
                {isDexMode
                  ? `${dexProviderName} prepares the DEX route for this swap.`
                  : "Relay calculates the final rate when your deposit arrives."}
              </p>

~~~

## swap-frontend/src/pages/ExchangePage.tsx

Lines 316 to 320

~~~tsx
    let interval: ReturnType<typeof setInterval> | undefined;

    const fetchExchange = async () => {
      try {
        let res = await getExchange(id);
~~~

Lines 341 to 343

~~~tsx
        if (res && ["finished", "failed", "refunded", "partial"].includes(res.status || "") && interval) {
          clearInterval(interval);
        }
~~~

Lines 359 to 361

~~~tsx
    interval = setInterval(fetchExchange, 5000);
    window.addEventListener("focus", fetchExchange);
    document.addEventListener("visibilitychange", refreshWhenVisible);
~~~

Lines 400 to 400

~~~tsx
  const depositAddress = exchange?.addressFrom || exchange?.relay?.depositAddress || "";
~~~

Lines 418 to 419

~~~tsx
  const isRelay = exchange?.provider === "relay";
  const isDepositExchange = isRelay || exchange?.provider === "chainflip";
~~~

Lines 452 to 452

~~~tsx
  const submittedDepositTxHash = depositTxHash || exchange?.relay?.depositHash || exchange?.chainflip?.depositHash || providerSwap?.depositHash || "";
~~~

Lines 980 to 980

~~~tsx
            {isRelay && exchange?.relay?.statusError && <p role="alert">Relay status is temporarily unavailable. Retrying automatically.</p>}
~~~

Lines 1182 to 1190

~~~tsx
                {isRelay && exchange?.relay && (
                  <>
                    <InfoRow label="Recipient address" value={exchange.addressTo || ""} />
                    <InfoRow label="Refund address" value={exchange.refundAddress || ""} />
                    <InfoRow label="Relay request ID" value={exchange.relay.requestId || ""} />
                    {submittedDepositTxHash && <InfoRow label="Deposit transaction" value={submittedDepositTxHash} />}
                    {exchange.relay.receiveHash && <InfoRow label="Settlement transaction" value={exchange.relay.receiveHash} />}
                  </>
                )}
~~~
