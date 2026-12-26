import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { sign, startApp } from './helpers.js';

let app; let customer; let restaurant;
before(async () => {
  app = await startApp();
  const a = await app.actors({ lat: 28.6, lng: 77.2 });
  [customer] = a.customers;
  [restaurant] = a.restaurants;
});
after(() => app.stop());

const newOrder = async () => (await app.order(customer, restaurant)).body;
const paymentOf = async (order) => (await app.get(`/api/orders/${order.id}`, customer.token)).body.payment_status;
const send = (raw, signature) => app.post('/api/payments/webhook', null, raw, signature && { 'X-Signature': signature });
const eventFor = (order, id = `evt_${order.id}`) =>
  JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });

test('a good event marks the order as paid', async () => {
  const order = await newOrder();
  const raw = eventFor(order);
  assert.equal((await send(raw, sign(raw))).status, 200);
  assert.equal(await paymentOf(order), 'PAID');
});

test('the exact bytes are signed, so spaces and key order do not matter', async () => {
  const order = await newOrder();
  const raw = `{ "type":"payment.succeeded",\n "data": {"amount": ${order.total}.0, "order_id":"${order.id}"}, "id":"evt_spaces" }`;
  assert.equal((await send(raw, sign(raw))).status, 200);
  assert.equal(await paymentOf(order), 'PAID');
});

test('forged and old events are refused', async () => {
  const order = await newOrder();
  const raw = eventFor(order);
  const now = Math.floor(Date.now() / 1000);
  const good = sign(raw);
  const bad = [
    undefined,
    '',
    'hello',
    `t=${now},v1=${'0'.repeat(64)}`,
    `t=${now},v1=abc`,
    sign(raw, now, 'wrong-secret'),
    sign(`${raw} `), // signature of another body
    good.replace(/t=\d+/, `t=${now + 5}`), // changed time
    sign(raw, now - 301), // real, but replayed later
    sign(raw, now + 400),
  ];
  for (const signature of bad) {
    const res = await send(raw, signature);
    assert.equal(res.status, 401, `should refuse: ${signature}`);
    assert.equal(res.body.error.code, 'BAD_SIGNATURE');
  }
  assert.equal(await paymentOf(order), 'PENDING');
});

test('the same event many times at once is used once', async () => {
  const order = await newOrder();
  const answers = await Promise.all(Array.from({ length: 15 }, () => app.pay(order, { id: 'evt_many' })));
  assert.ok(answers.every((a) => a.status === 200));
  assert.equal(answers.filter((a) => a.body.duplicate === false).length, 1);
  assert.equal(await app.db.collection('payment_events').countDocuments({ _id: 'evt_many' }), 1);
});

test('an old event id cannot pay for another order', async () => {
  const [a, b] = [await newOrder(), await newOrder()];
  await app.pay(a, { id: 'evt_reused' });
  assert.equal((await app.pay(b, { id: 'evt_reused' })).body.duplicate, true);
  assert.equal(await paymentOf(b), 'PENDING');
});

test('wrong amount, unknown order and unknown type', async () => {
  const order = await newOrder();
  const wrong = await app.pay(order, { amount: 1, id: 'evt_amount' });
  assert.equal(wrong.status, 422);
  assert.equal(await paymentOf(order), 'PENDING');
  assert.equal((await app.pay(order, { id: 'evt_amount' })).status, 200); // a corrected event still works
  assert.equal(await paymentOf(order), 'PAID');

  assert.equal((await app.pay({ id: 'f'.repeat(24), total: 1 })).status, 404);
  const other = JSON.stringify({ id: 'evt_x', type: 'something.else', data: {} });
  assert.equal((await send(other, sign(other))).body.ignored, true);
});

test('money for a cancelled order must go back', async () => {
  const order = await newOrder();
  await app.status(order, customer, 'CANCELLED');
  await app.pay(order);
  assert.equal(await paymentOf(order), 'REFUND_DUE');
});
