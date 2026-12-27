// Simulator: many customers order while riders move around and deliver.
// It checks from the outside that no order gets two riders and no rider goes over capacity.
//
//   npm run simulate                                         200 orders, 100 riders
//   npm run simulate -- --orders=300 --seconds=120           the brief's load test
//   npm run simulate -- --url=https://your-app.example.com
//
// The server needs EVAL_HOOKS=true and the same webhook secret.
import { createHmac, randomUUID } from 'node:crypto';
import { distanceM, randomNear } from '../src/lib/geo.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const URL_BASE = (args.url || 'http://localhost:3000').replace(/\/$/, '');
const RIDERS = Number(args.riders || 100);
const ORDERS = Number(args.orders || 200);
const SECONDS = Number(args.seconds || 90); // everything should be delivered within this time
const CAPACITY = Number(args.capacity || 2);
const SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const CITY = { lat: Number(args.lat || 28.6139), lng: Number(args.lng || 77.209) };
const PING_MS = 5000;
const STEP_M = 400; // riders move this far each second (fast, so the test is short)

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const problems = [];
const times = [];
let requests = 0;
let networkErrors = 0;

async function call(method, path, token, body, headers = {}) {
  requests += 1;
  const start = performance.now();
  try {
    const res = await fetch(URL_BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json().catch(() => null);
    times.push(performance.now() - start);
    if (res.status >= 500 || res.status === 429) problems.push(`${method} ${path} -> ${res.status}`);
    return { status: res.status, data };
  } catch (err) {
    networkErrors += 1;
    return { status: 0, data: null, err };
  }
}

const orders = new Map(); // id -> { readyAt, offeredAt, riders: Set, delivered }
const active = new Map(); // rider id -> Set of order ids
let stop = false;

async function runOrder(customer, restaurant) {
  const key = randomUUID();
  const body = { restaurant_id: restaurant.id, items: [{ name: 'Veg Biryani', quantity: 1 }], drop: randomNear(CITY, 2500) };
  // Send every order twice at the same moment. Only one may be created.
  const [a, b] = await Promise.all([1, 2].map(() => call('POST', '/api/orders', customer.token, body, { 'Idempotency-Key': key })));
  if (!a.data?.id || a.data.id !== b.data?.id) return problems.push(`Order create went wrong: ${a.status} ${b.status}`);
  const { id, total } = a.data;
  orders.set(id, { riders: new Set() });

  const event = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { order_id: id, amount: total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${event}`).digest('hex');
  await call('POST', '/api/payments/webhook', null, event, { 'X-Signature': `t=${t},v1=${v1}` });

  for (const status of ['ACCEPTED', 'READY']) {
    if (status === 'READY') orders.get(id).readyAt = Date.now();
    const res = await call('POST', `/api/orders/${id}/status`, restaurant.token, { status });
    if (res.status !== 200) return problems.push(`Order ${id} could not become ${status}: ${JSON.stringify(res.data)}`);
  }
}

async function pingLoop(rider) {
  await sleep(Math.random() * PING_MS); // spread the riders out
  while (!stop) {
    await call('POST', `/api/riders/${rider.id}/location`, rider.token, rider.place);
    await sleep(PING_MS);
  }
}

async function driveTo(rider, target) {
  while (!stop) {
    const left = distanceM(rider.place, target);
    if (left <= STEP_M) { rider.place = target; return; }
    const part = STEP_M / left;
    rider.place = {
      lat: rider.place.lat + (target.lat - rider.place.lat) * part,
      lng: rider.place.lng + (target.lng - rider.place.lng) * part,
    };
    await sleep(1000);
  }
}

// Looks for offers every second, also while driving.
async function offerLoop(rider, everyone) {
  const mine = active.get(rider.id);
  await sleep(Math.random() * 1000);
  while (!stop) {
    const { data } = await call('GET', `/api/riders/${rider.id}/offers`, rider.token);
    for (const { offer_id: offerId, order_id: orderId } of data?.offers ?? []) {
      const order = orders.get(orderId);
      if (!order) { // left over from an earlier run: say no, so it does not keep a seat
        await call('POST', `/api/riders/${rider.id}/offers/${offerId}/reject`, rider.token);
        continue;
      }
      order.offeredAt ??= Date.now();
      if (Math.random() < 0.05) {
        await call('POST', `/api/riders/${rider.id}/offers/${offerId}/reject`, rider.token);
        continue;
      }
      // Tap accept twice, while another rider tries to steal the same offer.
      const thief = everyone[Math.floor(Math.random() * everyone.length)];
      const path = (r) => `/api/riders/${r.id}/offers/${offerId}/accept`;
      const [first, second, stolen] = await Promise.all([
        call('POST', path(rider), rider.token),
        call('POST', path(rider), rider.token),
        thief === rider ? null : call('POST', path(thief), thief.token),
      ]);
      if (stolen?.status === 200) { order.riders.add(thief.id); problems.push(`Offer ${offerId} was stolen`); }
      const won = [first, second].find((r) => r.status === 200);
      if (won) {
        order.riders.add(rider.id);
        mine.add(orderId);
        rider.todo.push(won.data.order);
      }
      if (order.riders.size > 1) problems.push(`DOUBLE ASSIGNMENT on order ${orderId}`);
      if (mine.size > rider.capacity) problems.push(`Rider ${rider.id} is over capacity`);
    }
    await sleep(1000);
  }
}

// Collects everything the rider has accepted, then drops it off.
async function driveLoop(rider) {
  const mine = active.get(rider.id);
  while (!stop) {
    const bag = [];
    while (rider.todo.length) {
      const job = rider.todo.shift();
      await driveTo(rider, job.pickup);
      const res = await call('POST', `/api/orders/${job.id}/status`, rider.token, { status: 'PICKED_UP' });
      if (res.status === 200) bag.push(job);
      else if (!stop) problems.push(`Pick up failed: ${JSON.stringify(res.data)}`);
    }
    for (const job of bag) {
      await driveTo(rider, job.drop);
      mine.delete(job.id); // before the call, because the seat is free as soon as the server says so
      const res = await call('POST', `/api/orders/${job.id}/status`, rider.token, { status: 'DELIVERED' });
      if (res.status === 200) orders.get(job.id).delivered = true;
      else if (!stop) problems.push(`Delivery failed: ${JSON.stringify(res.data)}`);
    }
    await sleep(500);
  }
}

const percentile = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];

console.log(`${ORDERS} orders, ${RIDERS} riders, up to ${SECONDS}s, on ${URL_BASE}`);
const actors = await call('POST', '/api/eval/actors', null, {
  riders: RIDERS, restaurants: 20, customers: 50, near: CITY, rider_capacity: CAPACITY,
});
if (!actors.data?.riders) {
  console.error('Could not make test users. Is EVAL_HOOKS=true on the server?', actors.status, actors.err?.message ?? '');
  process.exit(1);
}
const { riders, restaurants, customers } = actors.data;
const startedAt = Date.now();
for (const rider of riders) {
  rider.place = randomNear(CITY, 2000);
  rider.todo = [];
  active.set(rider.id, new Set());
}
const loops = riders.flatMap((rider) => [pingLoop(rider), offerLoop(rider, riders), driveLoop(rider)]);

const gap = (SECONDS * 1000 * 0.5) / ORDERS; // all orders come in during the first half
const placing = [];
for (let i = 0; i < ORDERS; i += 1) {
  placing.push(runOrder(customers[i % customers.length], restaurants[i % restaurants.length]));
  await sleep(gap);
}
await Promise.all(placing);

const delivered = () => [...orders.values()].filter((o) => o.delivered).length;
while (delivered() < ORDERS && Date.now() - startedAt < SECONDS * 1000) await sleep(500);
const tookSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
stop = true;
await Promise.all(loops);

const waits = [...orders.values()].filter((o) => o.offeredAt && o.readyAt).map((o) => o.offeredAt - o.readyAt);
const doubles = [...orders.values()].filter((o) => o.riders.size > 1).length;
console.log({
  orders_made: orders.size,
  assigned: [...orders.values()].filter((o) => o.riders.size).length,
  delivered: delivered(),
  double_assignments: doubles,
  took_seconds: Number(tookSeconds),
  ready_to_offer_seen_ms: waits.length ? { half: percentile(waits, 0.5), p95: percentile(waits, 0.95) } : null,
  request_ms: { half: Math.round(percentile(times, 0.5)), p95: Math.round(percentile(times, 0.95)) },
  requests,
  network_errors: networkErrors,
  problems: problems.length,
});
if (problems.length) console.log([...new Set(problems)].slice(0, 20));
const good = !problems.length && !networkErrors && delivered() === ORDERS;
console.log(good ? 'PASS' : 'FAIL');
process.exit(good ? 0 : 1);
