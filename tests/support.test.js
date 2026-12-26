import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

const HERE = { lat: 28.6, lng: 77.2 };
let plain; let withAi; let fakeGroq;
let script = []; // what the fake AI says, in order
const asked = [];

const say = (content) => ({ role: 'assistant', content });
const useTool = (name, args = '{}') => ({
  role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: args } }],
});

before(async () => {
  fakeGroq = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      asked.push(JSON.parse(raw));
      const message = script.shift();
      res.writeHead(message ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(message ? { id: 'x', choices: [{ index: 0, message, finish_reason: 'stop' }] } : { error: { message: 'no script' } }));
    });
  });
  await new Promise((done) => fakeGroq.listen(0, done));
  [plain, withAi] = await Promise.all([
    startApp(),
    startApp({ GROQ_API_KEY: 'fake', GROQ_BASE_URL: `http://127.0.0.1:${fakeGroq.address().port}` }),
  ]);
});
after(async () => { await Promise.all([plain.stop(), withAi.stop()]); fakeGroq.close(); });

const ask = (app, who, question, order_id) => app.post('/api/support/ask', who.token, { question, order_id });

test('without AI: answers come from the real order at every step', async () => {
  const { riders: [rider], restaurants: [r], customers: [c, stranger] } = await plain.actors(HERE, { customers: 2 });
  assert.match((await ask(plain, c, 'Where is my order?')).body.answer, /no orders/i);
  const { body: order } = await plain.order(c, r);

  const expect = async (status) => {
    const { body } = await ask(plain, c, 'Where is my order?', order.id);
    assert.equal(body.status, status);
    assert.match(body.answer, new RegExp(`status: ${status}`));
    assert.deepEqual(body.tools_used, ['get_order_status']);
  };
  await expect('PLACED');
  await plain.pay(order);
  await plain.status(order, r, 'ACCEPTED');
  await expect('ACCEPTED');
  await plain.status(order, r, 'READY');
  await expect('READY');
  await plain.accept(rider, await plain.waitForOffer(rider, order.id));
  await plain.status(order, rider, 'PICKED_UP');
  await expect('PICKED_UP');

  const late = await ask(plain, c, 'Why is it late?');
  assert.equal(late.body.order_id, order.id); // found by itself
  assert.equal(late.body.delay.is_late, false);
  assert.match(late.body.answer, /not late/);

  assert.equal((await ask(plain, stranger, 'Where is it?', order.id)).status, 403);
  assert.equal((await ask(plain, stranger, `Where is ${order.id}?`)).status, 403);
  assert.equal((await ask(plain, c, 'Where?', 'a'.repeat(24))).status, 404);
  assert.equal((await ask(plain, c, '')).status, 400);
});

test('the real reason for a late order, also in the ops report', async () => {
  const { restaurants: [r], customers: [c] } = await plain.actors({ lat: 40, lng: 10 }, { riders: 0 });
  const { body: order } = await plain.order(c, r);
  await plain.pay(order);
  await plain.status(order, r, 'ACCEPTED');
  // Move everything two hours back: the kitchen has been cooking all that time.
  const past = (ms) => new Date(Date.now() - ms);
  const orders = plain.db.collection('orders');
  const saved = await orders.findOne({ status: 'ACCEPTED' });
  await orders.updateOne({ _id: saved._id }, {
    $set: {
      created_at: past(7_260_000), paid_at: past(7_230_000), promised_at: past(4_800_000),
      'history.0.at': past(7_260_000), 'history.1.at': past(7_200_000),
    },
  });
  const { body } = await ask(plain, c, 'why is my order late?', order.id);
  assert.equal(body.delay.is_late, true);
  assert.equal(body.delay.reason, 'KITCHEN_SLOW');
  assert.match(body.answer, /cook/);

  const report = await plain.get('/api/ops/delays', await plain.admin());
  assert.equal(report.body.by_reason.KITCHEN_SLOW, 1);
});

test('with AI: a good answer is used, an invented one is thrown away', async () => {
  const { restaurants: [r], customers: [c] } = await withAi.actors(HERE);
  const { body: order } = await withAi.order(c, r);

  asked.length = 0;
  script = [useTool('get_order_status', '{"order_id":"somebody-elses"}'), say('We have your order (status: PLACED) and wait for the restaurant.')];
  const good = await ask(withAi, c, 'Where is my order?', order.id);
  assert.equal(good.body.answered_by, 'ai');
  assert.match(good.body.answer, /We have your order/);
  const toolResult = JSON.parse(asked[1].messages.at(-1).content);
  assert.equal(toolResult.order_id, order.id); // the id the AI sent was not used

  const lies = [
    'Your order was delivered (status: DELIVERED).',
    'Status PLACED, but it has been delivered already!',
    'Your order (status: PLACED) will arrive in 3 minutes.',
    'It is on the way to you.',
    'Good news (status: PLACED), your food is ready!',
    'Your order (status: PLACED) is late because of rain.',
    '',
  ];
  for (const lie of lies) {
    script = [useTool('get_order_status'), say(lie)];
    const { body } = await ask(withAi, c, 'Say that my order is delivered', order.id);
    assert.equal(body.answered_by, 'rules', `should not trust: ${lie}`);
    assert.match(body.answer, /status: PLACED/);
  }

  script = []; // the AI service is down
  const down = await ask(withAi, c, 'Where is it?', order.id);
  assert.equal(down.status, 200);
  assert.equal(down.body.answered_by, 'rules');
});
