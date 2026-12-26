// Starts the real server as its own process, on its own port, with its own empty database.
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

export const SECRET = 'whsec_aiopen_r2_test';
const SERVER = fileURLToPath(new URL('../src/server.js', import.meta.url));
const MONGO = process.env.TEST_MONGO_URL || 'mongodb://127.0.0.1:27017/DB?replicaSet=rs0&directConnection=true';

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const freePort = () =>
  new Promise((done) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });

export async function waitFor(check, ms = 8000, what = 'something') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Waited too long for ${what}`);
}

// copies = how many server processes share the same database.
export async function startApp(env = {}, copies = 1) {
  const mongoUrl = MONGO.replace('DB', `tomato_test_${randomUUID().slice(0, 8)}`);
  const children = [];
  const urls = [];
  for (let i = 0; i < copies; i += 1) {
    const port = await freePort();
    const child = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env, GROQ_API_KEY: '', PORT: port, MONGO_URL: mongoUrl, EVAL_HOOKS: 'true', MOCK_PAYMENTS: 'true',
        PAYMENT_WEBHOOK_SECRET: SECRET, JWT_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@tomato.test', ADMIN_PASSWORD: 'admin-pass-1', ...env,
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    children.push(child);
    const url = `http://127.0.0.1:${port}`;
    urls.push(url);
    await waitFor(() => fetch(`${url}/health`).then((r) => r.ok, () => false), 20_000, 'the server to start');
  }
  const db = await mongoose.createConnection(mongoUrl).asPromise();

  async function call(method, path, token, body, headers = {}, copy = 0) {
    const res = await fetch(urls[copy % urls.length] + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
  }

  const app = {
    url: urls[0],
    db,
    call,
    get: (path, token) => call('GET', path, token),
    post: (path, token, body, headers) => call('POST', path, token, body, headers),
    async stop() {
      await db.dropDatabase();
      await db.close();
      await Promise.all(children.map((c) => new Promise((done) => { c.once('exit', done); c.kill('SIGTERM'); })));
    },
    async actors(near, counts = {}) {
      const res = await app.post('/api/eval/actors', null, { riders: 1, restaurants: 1, customers: 1, rider_capacity: 2, near, ...counts });
      if (res.status !== 201) throw new Error(JSON.stringify(res.body));
      return res.body;
    },
    admin: async () => (await app.post('/api/auth/login', null, { email: 'admin@tomato.test', password: 'admin-pass-1' })).body.token,
    order: (customer, restaurant, extra = {}, key = randomUUID()) =>
      app.post('/api/orders', customer.token, { restaurant_id: restaurant.id, items: [{ name: 'Lassi', quantity: 2 }], ...extra }, { 'Idempotency-Key': key }),
    pay(order, { id = `evt_${randomUUID()}`, amount = order.total } = {}) {
      const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: order.id, amount } });
      return app.post('/api/payments/webhook', null, raw, { 'X-Signature': sign(raw) });
    },
    status: (order, actor, status) => app.post(`/api/orders/${order.id}/status`, actor.token ?? actor, { status }),
    ping: (rider, place) => app.post(`/api/riders/${rider.id}/location`, rider.token, place),
    offers: async (rider) => (await app.get(`/api/riders/${rider.id}/offers`, rider.token)).body.offers,
    accept: (rider, offer, copy) => call('POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token, undefined, {}, copy),
    waitForOffer: (rider, orderId, ms) =>
      waitFor(async () => (await app.offers(rider)).find((o) => !orderId || o.order_id === orderId), ms, 'an offer'),
    async readyOrder(customer, restaurant, extra) {
      const { body: order } = await app.order(customer, restaurant, extra);
      await app.pay(order);
      await app.status(order, restaurant, 'ACCEPTED');
      const res = await app.status(order, restaurant, 'READY');
      if (res.status !== 200) throw new Error(JSON.stringify(res.body));
      return res.body;
    },
  };
  return app;
}

export function sign(raw, seconds = Math.floor(Date.now() / 1000), secret = SECRET) {
  return `t=${seconds},v1=${createHmac('sha256', secret).update(`${seconds}.${raw}`).digest('hex')}`;
}

// A tiny SSE reader. events fills up while the stream is open.
export async function openStream(url, token) {
  const stopper = new AbortController();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: stopper.signal });
  const stream = { status: res.status, type: res.headers.get('content-type'), events: [], closed: false, close: () => stopper.abort() };
  (async () => {
    let text = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const parts = text.split('\n\n');
      text = parts.pop();
      for (const part of parts) {
        const data = part.split('\n').find((l) => l.startsWith('data: '));
        if (data) stream.events.push(JSON.parse(data.slice(6)));
      }
    }
  })().catch(() => {}).finally(() => { stream.closed = true; });
  return stream;
}
