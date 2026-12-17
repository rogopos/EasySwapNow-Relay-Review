// Review-only defaults. Never load the operator's credentials or contact mainnet.
process.env.RELAY_API_BASE_URL = 'http://127.0.0.1:1';
process.env.RELAY_API_KEY = '';
process.env.RELAY_CURRENCY_CACHE_MS = '300000';
process.env.NO_PROXY = '127.0.0.1';
