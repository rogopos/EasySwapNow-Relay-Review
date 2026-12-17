const axios = require("axios");
const axiosRetry = require("axios-retry").default;

const API_BASE_URL = process.env.RELAY_API_BASE_URL || "https://api.relay.link";
const API_KEY = process.env.RELAY_API_KEY || "";
const CACHE_MS = Number(process.env.RELAY_CURRENCY_CACHE_MS || 5 * 60 * 1000);
const TIMEOUT_MS = Number(process.env.RELAY_TIMEOUT_MS || 30000);
const NATIVE_ADDRESS = "0x0000000000000000000000000000000000000000";

const client = axios.create({
  baseURL: API_BASE_URL.replace(/\/+$/, ""),
  timeout: TIMEOUT_MS,
  headers: { Accept: "application/json", "Content-Type": "application/json" },
});

axiosRetry(client, {
  retries: 2,
  retryDelay: axiosRetry.exponentialDelay,
  retryCondition(error) {
    return axiosRetry.isNetworkOrIdempotentRequestError(error) ||
      error?.response?.status === 429 || error?.response?.status >= 500;
  },
});

let chainCache = { expiresAt: 0, chains: [] };
let currencyCache = { expiresAt: 0, currencies: [] };

async function getChains({ force = false } = {}) {
  if (!force && chainCache.expiresAt > Date.now() && chainCache.chains.length) return chainCache.chains;

  const data = await request("get", "/chains");
  const chains = Array.isArray(data?.chains) ? data.chains : [];
  if (!chains.length) throw createError(502, "Relay returned an invalid chains response", { details: data });

  chainCache = { expiresAt: Date.now() + CACHE_MS, chains };
  return chains;
}

async function getCurrencies({ force = false } = {}) {
  if (!force && currencyCache.expiresAt > Date.now() && currencyCache.currencies.length) {
    return currencyCache.currencies;
  }

  const chainData = await getChains();
  const groups = await Promise.all([{}, { symbol: "BTC" }, { symbol: "ETH" }].map(filter =>
    request("post", "/currencies/v2", {
      verified: true, depositAddressOnly: true, includeAllChains: true, limit: 100, ...filter,
    })
  ));
  const byKey = new Map();
  for (const entry of groups.flat()) {
    const currency = toCurrency(entry, chainData);
    if (!currency?.enabled || !["evm", "svm", "bvm"].includes(currency.relay.vmType)) continue;
    const key = currencyKey(currency);
    // The UI identifies assets by ticker and network. Exclude ambiguous contracts.
    if (!byKey.has(key)) byKey.set(key, currency);
    else if (byKey.get(key)?.relay.address !== entry.address) byKey.set(key, null);
  }
  const currencies = [...byKey.values()].filter(Boolean);
  if (!currencies.length) throw createError(502, "Relay returned no usable currencies");

  currencyCache = { expiresAt: Date.now() + CACHE_MS, currencies };
  return currencies;
}

async function getPairMap() {
  const currencies = await getCurrencies();
  return currencies.reduce((map, currency) => {
    if (currency.enabled !== false) map[currencyKey(currency).toLowerCase()] = ["*"];
    return map;
  }, {});
}

async function quote(payload) {
  const amount = payload.amount || payload.depositAmount || payload.withdrawalAmount;
  validateAmount(amount);

  const from = await resolveCurrency(payload.from || {
    ticker: payload.tickerFrom || payload.coinFrom,
    network: payload.networkFrom || payload.coinFromNetwork,
  });
  const to = await resolveCurrency(payload.to || {
    ticker: payload.tickerTo || payload.coinTo,
    network: payload.networkTo || payload.coinToNetwork,
  });

  if (payload.fixed || payload.reverse || from === to) throw createError(400, "Choose two different assets for an exact-input swap.");
  const originCurrency = from.relay;
  const destinationCurrency = to.relay;
  // Only estimates can omit addresses. createTransaction requires both before requesting a fresh quote.
  const preview = {
    evm: "0x03508bb71268bba25ecacc8f620e01866650532c", svm: "So11111111111111111111111111111111111111112",
    bvm: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
  };
  const user = cleanAddress(payload.userRefundAddress || payload.refundAddress) || preview[originCurrency.vmType];
  const body = {
    user, refundTo: user, useDepositAddress: true, strict: true,
    recipient: cleanAddress(payload.addressTo) || preview[destinationCurrency.vmType],
    originChainId: originCurrency.chainId, destinationChainId: destinationCurrency.chainId,
    originCurrency: originCurrency.address, destinationCurrency: destinationCurrency.address,
    amount: toBaseUnits(amount, originCurrency.decimals), tradeType: "EXACT_INPUT",
  };
  if (payload.slippagePercent !== undefined) {
    const slippage = Number(payload.slippagePercent);
    if (!Number.isFinite(slippage) || slippage < 0 || slippage > 100) {
      throw createError(400, "Slippage must be between 0 and 100 percent");
    }
    body.slippageTolerance = String(Math.round(slippage * 100));
  }

  const data = await request("post", "/quote/v3", body);
  const output = data?.details?.currencyOut;
  const input = data?.details?.currencyIn;
  if (!data?.requestId || !Array.isArray(data?.steps)) {
    throw createError(400, "Relay could not create an executable quote", { details: data });
  }

  const amountOut = formatBaseUnits(output?.amount, destinationCurrency.decimals);
  const amountIn = formatBaseUnits(input?.amount, originCurrency.decimals);
  const matchesAsset = (currency, expected) => currency?.chainId === expected.chainId &&
    cleanAddress(currency.address) === cleanAddress(expected.address);
  if (!matchesAsset(input?.currency, originCurrency) || !matchesAsset(output?.currency, destinationCurrency) ||
      cleanAddress(data.details.recipient) !== body.recipient || input?.amount !== body.amount || !(Number(amountOut) > 0) ||
      !data.steps.some(step => step.depositAddress?.address && step.depositAddress.type === "strict")) {
    throw createError(400, "Relay could not quote a single-use deposit for this pair.");
  }
  return {
    data,
    raw: data,
    amount: amountOut,
    request: body,
    requestId: data.requestId,
    fromCurrency: from,
    toCurrency: to,
    reverse: Boolean(payload.reverse),
    rateId: data.requestId,
    rate: data?.details?.rate || null,
    min: null,
    max: null,
    expiresIn: data?.details?.timeEstimate || null,
    amountFrom: amountIn || String(amount),
    amountTo: amountOut || "",
  };
}

async function getRange() {
  return { min: null, max: null, unlimitedMax: false };
}

async function getUsdValues({ fromCurrency, toCurrency, fromAmount, toAmount, quote }) {
  const details = quote?.raw?.details || quote?.data?.details;
  const relayFromUsd = numberOrZero(details?.currencyIn?.amountUsd);
  const relayToUsd = numberOrZero(details?.currencyOut?.amountUsd);

  return {
    fromUsd: relayFromUsd || numberOrZero(fromCurrency?.usdPrice) * numberOrZero(fromAmount),
    toUsd: relayToUsd || numberOrZero(toCurrency?.usdPrice) * numberOrZero(toAmount),
  };
}

async function createTransaction(payload) {
  if (!cleanAddress(payload.addressTo) || !cleanAddress(payload.userRefundAddress || payload.refundAddress)) {
    throw createError(400, "Enter recipient and source-network refund addresses.");
  }

  const quoteResult = await quote({
    ...payload, from: { ticker: payload.tickerFrom, network: payload.networkFrom },
    to: { ticker: payload.tickerTo, network: payload.networkTo },
  });
  const data = quoteResult.raw;
  const depositStep = data.steps.find(step => step.depositAddress?.type === "strict");
  const depositAddress = depositStep?.depositAddress?.address || "";

  if (!depositAddress) {
    throw createError(400, "Relay did not return a deposit address for this exchange", { details: data });
  }

  const id = data.requestId;
  const now = new Date().toISOString();
  return {
    id,
    provider: "relay",
    status: "waiting",
    amountFrom: quoteResult.amountFrom,
    amountTo: quoteResult.amountTo,
    tickerFrom: quoteResult.fromCurrency.ticker,
    networkFrom: quoteResult.fromCurrency.network,
    tickerTo: quoteResult.toCurrency.ticker,
    networkTo: quoteResult.toCurrency.network,
    addressFrom: depositAddress,
    addressTo: cleanAddress(payload.addressTo || payload.withdrawal),
    depositExtraId: null,
    depositExtraName: null,
    refundAddress: quoteResult.request.refundTo,
    refundExtraId: null,
    createdAt: now,
    completedAt: "",
    relay: {
      requestId: id,
      status: "waiting",
      depositAddress,
      depositAddressId: depositStep?.depositAddressId || null,
      depositHash: null,
      receiveHash: null,

      fixed: Boolean(payload.fixed),
      reverse: Boolean(payload.reverse),
    },
  };
}

async function refreshExchangeStatus(exchange) {
  const swap = exchange.relay;
  if (["finished", "refunded", "failed"].includes(exchange.status) || Date.now() - (swap.checkedAt || 0) < 5000) return exchange;
  let requestId = swap.requestId || exchange.id;
  try {
    let data = await getTransactionStatusData(requestId);
    if (data.status === "waiting" && exchange.addressFrom) {
      const result = await request("get", "/requests/v3", undefined, { depositAddress: exchange.addressFrom });
      const active = result.requests?.find(item => item.id && !item.supersededByRequestId &&
        !item.duplicateDeposits?.parentRequestId && item.status !== "waiting" &&
        item.depositAddress?.address === exchange.addressFrom && item.depositAddress.type === "strict");
      if (active && active.id !== requestId) {
        requestId = active.id;
        data = await getTransactionStatusData(requestId);
      }
    }
    const status = settlementStatus(data);
    return {
      ...exchange, status,
      completedAt: status === "finished" ? new Date().toISOString() : exchange.completedAt,
      relay: { ...swap, requestId, checkedAt: Date.now(), status: data.status, statusError: null,
        refundFailReason: data.refundFailReason,
        depositHash: data.inTxHashes?.[0] || swap.depositHash,
        receiveHash: data.txHashes?.[0] || swap.receiveHash },
    };
  } catch (error) {
    return { ...exchange, relay: { ...swap, checkedAt: Date.now(), statusError: error.message } };
  }
}

function settlementStatus(data) {
  if (data.status === "success" && !data.txHashes?.[0]) return "sending";
  if (data.status === "failure" && data.refundFailReason) return "failed";
  return mapStatus(data.status);
}

async function getTransaction(id) {
  const requestId = String(id || "").trim();
  if (!requestId) throw createError(400, "Transaction id is required");
  const data = await getTransactionStatusData(requestId);

  return {
    id: requestId,
    provider: "relay",
    status: settlementStatus(data),
    amountFrom: "",
    amountTo: "",
    tickerFrom: "",
    networkFrom: "",
    tickerTo: "",
    networkTo: "",
    addressFrom: "",
    addressTo: "",
    depositExtraId: null,
    depositExtraName: null,
    refundAddress: "",
    refundExtraId: null,
    createdAt: data.quoteCreatedAt ? new Date(data.quoteCreatedAt).toISOString() : new Date().toISOString(),
    completedAt: settlementStatus(data) === "finished" ? new Date(data.updatedAt || Date.now()).toISOString() : "",
    relay: {
      requestId,
      status: data.status,
      depositAddress: "",
      depositAddressId: null,
      depositHash: (data.inTxHashes || [])[0] || null,
      receiveHash: (data.txHashes || [])[0] || null,
      raw: data,
    },
  };
}

async function getTransactionStatusData(id) {
  const data = await request("get", "/intents/status/v3", undefined, { requestId: id });
  if (!data?.status) throw createError(502, "Relay returned an invalid status response", { details: data });
  return data;
}

async function getTransactionStatus(id) {
  return (await getTransactionStatusData(id)).status;
}

function mapStatus(status) {
  switch (String(status || "").toLowerCase()) {
    case "success": return "finished";
    case "refund": return "refunded";
    case "submitted": return "sending";
    case "pending": return "exchanging";
    case "depositing": return "confirming";
    case "waiting": return "waiting";
    case "failure": return "exchanging";
    default: return "waiting";
  }
}

function currencyKey(currency) {
  const ticker = cleanTicker(currency?.ticker);
  const network = normalizeNetwork(currency?.network);
  return `${ticker}:${network}`;
}

function matchesNetwork(currency, network) {
  const candidate = normalizeNetwork(currency?.network);
  const requested = normalizeNetwork(network);
  if (!requested) return true;
  if (candidate === requested) return true;

  const chainName = normalizeNetwork(currency?.relay?.chainName);
  if (chainName === requested) return true;

  const aliases = {
    ethereum: ["eth", "ethereum"],
    "binance-smart-chain": ["bsc", "bnb", "binance", "binance-smart-chain"],
    "matic-network": ["polygon", "matic", "pol", "matic-network"],
    "avalanche-network": ["avalanche", "avax", "avaxc", "avalanche-network"],
    "arbitrum-network": ["arbitrum", "arb", "arbitrum-one", "arbitrum-network"],
  };
  const candidates = aliases[candidate] || aliases[chainName] || [candidate, chainName];
  return candidates.some((value) => normalizeNetwork(value) === normalizeNetwork(requested));
}

function toCurrency(entry, chains) {
  const ticker = cleanTicker(entry?.symbol);
  if (!ticker || entry?.chainId === undefined || entry?.address === undefined) return null;

  const chain = chains.find((item) => Number(item.id) === Number(entry.chainId));
  const network = normalizeNetwork(chain?.name || chain?.displayName || String(entry.chainId));
  const native = Boolean(entry?.metadata?.isNative) || entry.address === NATIVE_ADDRESS;

  return {
    ticker,
    network,
    name: entry.name || ticker,
    image: entry.metadata?.logoURI || "",
    provider: "relay", enabled: Boolean(chain && !chain.disabled),
    isFiat: false,
    isAvailableFixed: false,
    isAvailableFloat: true,
    hasExtra: false,
    extraName: null,
    decimals: entry.decimals,
    usdPrice: null,
    relay: {
      chainId: Number(entry.chainId),
      address: entry.address,
      decimals: entry.decimals,
      vmType: entry.vmType || chain?.vmType,
      native,
      chainName: chain?.name || chain?.displayName || network,

    },
  };
}

async function resolveCurrency(currencyLike) {
  const ticker = cleanTicker(currencyLike?.relay?.ticker || currencyLike?.ticker || currencyLike?.code || currencyLike?.symbol);
  const network = cleanTicker(currencyLike?.relay?.network || currencyLike?.network || "");
  if (!ticker) throw createError(400, "Currency is required");

  const currencies = await getCurrencies();
  const currency = currencies.find(item => item.ticker === ticker && network && matchesNetwork(item, network));
  if (!currency) throw createError(400, `Unsupported Relay asset: ${ticker}`);
  if (currency.enabled === false) throw createError(400, `Relay asset disabled: ${ticker}`);
  return currency;
}

function cleanAddress(address) {
  if (!address) return "";
  const value = String(address).trim();
  if (/^0x[a-f0-9]{40}$/i.test(value)) return value.toLowerCase();
  if (/^(bc1|tb1|bcrt1)[a-z0-9]{20,}$/i.test(value) || /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(value)) {
    return value;
  }
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return value;
  throw createError(400, `Invalid address: ${address}`);
}

function cleanTicker(ticker) {
  if (!ticker) return "";
  return String(ticker).trim().replace(/^[$%]+/, "").toUpperCase();
}

function normalizeNetwork(name) {
  if (!name) return "";
  const value = String(name).trim().toLowerCase();
  if (value === "eth") return "ethereum";
  if (value === "bsc") return "binance-smart-chain";
  if (value === "polygon" || value === "matic" || value === "pol") return "matic-network";
  if (value === "avalanche" || value === "avax") return "avalanche-network";
  if (value === "arbitrum" || value === "arb") return "arbitrum-network";
  return value;
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function toBaseUnits(amount, decimals) {
  const amountText = String(amount).trim();
  const decimalCount = Number(decimals);
  if (!/^\d+(?:\.\d+)?$/.test(amountText) || !Number.isFinite(decimalCount) || decimalCount < 0) {
    throw createError(400, "Invalid amount");
  }

  const [whole, fraction = ""] = amountText.split(".");
  const precision = Math.floor(decimalCount);
  if (fraction.length > precision) throw createError(400, "Amount has too many decimal places");
  const base = `${whole}${fraction.padEnd(precision, "0")}`.replace(/^0+(?=\d)/, "");
  if (!/^\d+$/.test(base)) throw createError(400, "Invalid amount");
  return base;
}

function formatBaseUnits(amount, decimals) {
  const raw = String(amount ?? "").trim();
  const precision = Number(decimals);
  if (!/^\d+$/.test(raw) || !Number.isFinite(precision) || precision < 0) return "0";

  const count = Math.floor(precision);
  const padded = raw.padStart(count + 1, "0");
  if (count === 0) return padded.replace(/^0+(?=\d)/, "");
  const whole = padded.slice(0, -count).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(-count).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

function validateAmount(amount) {
  if (!/^\d+(?:\.\d+)?$/.test(String(amount ?? "").trim()) || Number(amount) <= 0) {
    throw createError(400, "Invalid amount");
  }
}

function fallbackIcon(ticker) {
  if (!ticker) return null;
  const first = ticker.charCodeAt(0) % 4;
  return `https://cryptoicon-api.vercel.app/api/icon/${["btc", "eth", "xrp", "ltc"][first]}`;
}

function createError(status, message, data) {
  const error = new Error(message);
  error.name = "RelayError";
  error.status = status;
  error.data = data || {};
  return error;
}

async function request(method, path, data, params) {
  const url = `${client.defaults.baseURL}${path}`;
  const options = { method, url, data, params, headers: API_KEY ? { "x-api-key": API_KEY } : {} };
  if (method === "get") delete options.data;
  if (method === "post") options.headers["Content-Type"] = "application/json";

  try {
    const response = await client.request(options);
    return response.data;
  } catch (error) {
    if (error.response?.data) {
      const body = error.response.data;
      throw createError(error.response.status || 502, body.message || body.errorCode || "Relay request failed", body);
    }
    throw createError(502, error.message || "Relay request failed");
  }
}

module.exports = {
  getChains,
  getCurrencies,
  getPairMap,
  quote,
  getRange,
  getUsdValues,
  createTransaction,
  refreshExchangeStatus,
  getTransaction,
  getTransactionStatus,
  mapStatus,
  cleanAddress,
  cleanTicker,
  normalizeNetwork,
  numberOrZero,
  toBaseUnits,
  formatBaseUnits,
  validateAmount,
  fallbackIcon,
};
