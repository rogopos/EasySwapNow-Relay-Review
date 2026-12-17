const test = require('node:test');
const assert = require('node:assert/strict');

const relay = require('../src/providers/relay');

test('Relay status codes map to exchange lifecycle states', () => {
  assert.equal(relay.mapStatus('success'), 'finished');
  assert.equal(relay.mapStatus('refund'), 'refunded');
  assert.equal(relay.mapStatus('pending'), 'exchanging');
  assert.equal(relay.mapStatus('waiting'), 'waiting');
});

test('Relay quote rejects zero or malformed amounts', async () => {
  await assert.rejects(() => relay.quote({ amount: '0', from: { ticker: 'ETH' }, to: { ticker: 'USDC' } }), /valid amount/i);
});

test('Relay creation binds the refund and recipient to a fresh strict quote', async t => {
  const eth = { symbol: 'ETH', chainId: 1, decimals: 18, address: '0x' + '0'.repeat(40) };
  const usdc = { symbol: 'USDC', chainId: 1, decimals: 6, address: '0x' + '1'.repeat(40) };
  const payload = {
    tickerFrom: 'ETH', networkFrom: 'ethereum', tickerTo: 'USDC', networkTo: 'ethereum',
    amount: '0.123456789012345678', addressTo: '0x' + '2'.repeat(40), userRefundAddress: '0x' + '3'.repeat(40),
  };
  let type = 'strict';
  t.mock.method(require('axios').Axios.prototype, '_request', async ({ url, data }) => {
    if (url.endsWith('/chains')) return { data: { chains: [{ id: 1, name: 'ethereum', vmType: 'evm' }] } };
    if (url.endsWith('/currencies/v2')) return { data: [eth, usdc] };
    assert.ok(url.endsWith('/quote/v3'));
    assert.equal(data.refundTo, payload.userRefundAddress);
    assert.equal(data.recipient, payload.addressTo);
    assert.equal(data.amount, '123456789012345678');
    assert.ok(data.strict && data.useDepositAddress);
    return { data: { requestId: 'request', steps: [{ depositAddress: { address: 'deposit', type } }],
      details: { recipient: data.recipient, currencyIn: { currency: eth, amount: data.amount },
        currencyOut: { currency: usdc, amount: '123456789' } } } };
  });
  await assert.rejects(relay.createTransaction({ ...payload, userRefundAddress: '' }), /refund/);
  await assert.rejects(relay.createTransaction({ ...payload, networkFrom: 'unknown' }), /Unsupported/);
  const order = await relay.createTransaction(payload);
  assert.equal(order.amountTo, '123.456789');
  assert.equal(order.addressFrom, 'deposit');
  assert.equal(order.refundAddress, payload.userRefundAddress);
  type = 'open';
  await assert.rejects(relay.createTransaction(payload), /single-use/);
});

test('Relay follows regenerated requests and waits for settlement while preserving order details', async t => {
  const original = { id: 'initial', addressFrom: 'deposit', amountFrom: '1', relay: { requestId: 'initial' } };
  let response = { status: 'failure' };
  t.mock.method(require('axios').Axios.prototype, '_request', async ({ url, params }) => {
    if (url.endsWith('/requests/v3')) return { data: { requests: [
      { id: 'new', status: 'pending', depositAddress: { address: 'deposit', type: 'strict' } },
    ] } };
    return { data: params.requestId === 'initial' ? { status: 'waiting' } : response };
  });
  assert.equal((await relay.refreshExchangeStatus(original)).status, 'exchanging');
  response = { status: 'success' };
  assert.equal((await relay.refreshExchangeStatus(original)).status, 'sending');
  response.txHashes = ['fill'];
  const order = await relay.refreshExchangeStatus(original);
  assert.equal(order.id, 'initial');
  assert.equal(order.relay.requestId, 'new');
  assert.equal(order.status, 'finished');
  assert.equal(order.amountFrom, '1');
  assert.equal(order.relay.receiveHash, 'fill');
});
