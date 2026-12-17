const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('preview, strict deposit, replacement ID and payout using synthetic HTTP fixtures', async t => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-demo-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sandbox, 'src/store'), { recursive: true });
  fs.copyFileSync(require.resolve('../src/store/exchangeStore'), path.join(sandbox, 'src/store/exchangeStore.js'));
  const store = require(path.join(sandbox, 'src/store/exchangeStore.js'));
  const recipient = '0x' + '2'.repeat(40);
  const refund = '0x' + '3'.repeat(40);
  const eth = { chainId: 1, symbol: 'ETH', address: '0x' + '0'.repeat(40), decimals: 18 };
  const usdc = { chainId: 8453, symbol: 'USDC', address: '0x' + '1'.repeat(40), decimals: 6 };
  const depositAddress = { type: 'strict', address: 'SYNTHETIC-NO-DEPOSITS' };
  let quotes = 0;
  let paid = false;
  process.env.RELAY_API_KEY = 'fixture';
  axios.defaults.adapter = async config => {
    const endpoint = new URL(config.url).pathname;
    const body = config.data && JSON.parse(config.data);
    assert.equal(config.headers.get('x-api-key'), 'fixture');
    const reply = data => ({ data, status: 200, headers: {}, config });
    if (endpoint === '/chains') return reply({ chains: [
      { name: 'ethereum', id: 1, vmType: 'evm' }, { name: 'base', id: 8453, vmType: 'evm' }
    ] });
    if (endpoint === '/currencies/v2') return reply([eth, usdc]);
    console.log(config.method.toUpperCase(), endpoint, JSON.stringify(body || config.params));
    if (endpoint === '/quote/v3') {
      quotes++;
      assert.equal(body.amount, '100000000000000000');
      assert.equal(body.slippageTolerance, '100');
      assert.ok(body.strict && body.useDepositAddress);
      if (quotes === 2) {
        assert.equal(body.refundTo, refund);
        assert.equal(body.user, refund);
        assert.equal(body.recipient, recipient);
      }
      return reply({ requestId: quotes === 1 ? 'preview' : 'original',
        steps: [{ depositAddress }], details: { recipient: body.recipient,
          currencyIn: { currency: eth, amount: body.amount },
          currencyOut: { currency: usdc, amount: '150000000' } } });
    }
    if (endpoint === '/requests/v3') {
      assert.equal(config.params.depositAddress, depositAddress.address);
      return reply({ requests: [
        { id: 'duplicate', duplicateDeposits: { parentRequestId: 'original' }, status: 'refund', depositAddress },
        { id: 'reissued', status: 'pending', depositAddress }
      ] });
    }
    assert.equal(endpoint, '/intents/status/v3');
    if (config.params.requestId === 'original') return reply({ status: 'waiting' });
    assert.equal(config.params.requestId, 'reissued');
    return reply(paid ? { status: 'success', txHashes: ['mock-fill'] } : { status: 'pending', inTxHashes: ['mock-in'] });
  };
  const relay = require('../src/providers/relay');
  const from = { ticker: 'ETH', network: 'ethereum' };
  const to = { ticker: 'USDC', network: 'base' };
  const input = { amount: '0.1', slippagePercent: 1 };
  const preview = await relay.quote({ ...input, from, to });
  assert.equal(preview.amountTo, '150');
  const order = await relay.createTransaction({ ...input, tickerFrom: from.ticker, networkFrom: from.network,
    tickerTo: to.ticker, networkTo: to.network, userRefundAddress: refund, addressTo: recipient });
  assert.equal(order.id, 'original');
  assert.equal(order.addressFrom, depositAddress.address);
  store.saveExchange(order);
  const active = await relay.refreshExchangeStatus(store.getExchange(order.id));
  assert.equal(active.status, 'exchanging');
  assert.equal(active.relay.requestId, 'reissued');
  paid = true;
  active.relay.checkedAt = 0; // Advance beyond the polling guard without sleeping.
  const done = await relay.refreshExchangeStatus(active);
  store.updateExchange(order.id, () => done);
  assert.equal(done.status, 'finished');
  assert.equal(done.relay.depositHash, 'mock-in');
  assert.equal(done.relay.receiveHash, 'mock-fill');
  assert.equal(done.id, 'original');
  assert.equal(done.refundAddress, refund);
  console.log('Local ID:', done.id, 'Active Relay ID:', done.relay.requestId, 'Status:', done.status);
});

test('refund, terminal refund failure and transient upstream errors', async () => {
  const relay = require('../src/providers/relay');
  const order = { id: 'original', status: 'confirming', relay: { requestId: 'reissued' } };
  // Exercise the same adapter through a separate isolated module instance.
  delete require.cache[require.resolve('../src/providers/relay')];
  let status = { status: 'refund' };
  axios.defaults.adapter = async config => {
    if (!status) throw new Error('simulated outage');
    return { config, status: 200, data: status, headers: {} };
  };
  const isolated = require('../src/providers/relay');
  assert.equal((await isolated.refreshExchangeStatus(order)).status, 'refunded');
  status = { status: 'failure', refundFailReason: 'AMOUNT_TOO_LOW_TO_REFUND' };
  assert.equal((await isolated.refreshExchangeStatus(order)).status, 'failed');
  status = null;
  const stale = await isolated.refreshExchangeStatus(order);
  assert.equal(stale.status, order.status);
  assert.ok(stale.relay.statusError);
  assert.equal(relay.mapStatus('failure'), 'exchanging');
});
