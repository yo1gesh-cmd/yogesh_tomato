import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openStream, sleep, startApp, waitFor } from './helpers.js';

const HERE = { lat: 28.6, lng: 77.2 };
let app;
before(async () => { app = await startApp({}, 2); });
after(() => app.stop());

test('a customer sees every status, the moving rider and a falling ETA', async () => {
  const { riders: [rider], restaurants: [r], customers: [c, stranger] } = await app.actors(HERE, { customers: 2 });
  const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
  const at = (km) => ({ lat: location.lat + km / 111.32, lng: location.lng });
  const { body: order } = await app.order(c, r, { drop: at(4) });
  const track = `${app.url}/api/orders/${order.id}/track`;

  assert.equal((await openStream(track, stranger.token)).status, 403);
  assert.equal((await fetch(track)).status, 401);
  const stream = await openStream(track, c.token);
  const quiet = await openStream(`${track}?token=${c.token}`, ''); // the browser way
  assert.match(stream.type, /text\/event-stream/);
  const seen = (type, more = () => true) => waitFor(() => stream.events.find((e) => e.type === type && more(e)), 5000, type);
  assert.equal((await seen('snapshot')).status, 'PLACED');

  await app.pay(order);
  await app.status(order, r, 'ACCEPTED');
  // This change is made on the OTHER copy of the server.
  await app.call('POST', `/api/orders/${order.id}/status`, r.token, { status: 'READY' }, {}, 1);
  await seen('status', (e) => e.status === 'READY');
  await app.ping(rider, at(-1));
  await app.accept(rider, await app.waitForOffer(rider, order.id));
  assert.equal((await seen('rider_assigned')).rider.id, rider.id);
  await app.status(order, rider, 'PICKED_UP');

  const etas = [];
  for (const km of [0, 1, 2, 3, 3.9]) {
    await app.ping(rider, at(km));
    const event = await seen('location', (e) => e.status === 'PICKED_UP' && Math.abs(e.location.lat - at(km).lat) < 1e-9);
    etas.push(event.eta_seconds);
  }
  assert.deepEqual(etas, [...etas].sort((a, b) => b - a), 'the ETA must go down');
  assert.ok(etas[0] > 10 * 60 && etas[0] < 25 * 60, `4 km should take about 16 minutes, got ${etas[0]}s`);
  assert.ok(etas.at(-1) < 60);

  await app.status(order, rider, 'DELIVERED');
  await seen('end');
  await waitFor(() => stream.closed && quiet.closed, 3000, 'the streams to close');
  assert.deepEqual(
    stream.events.filter((e) => e.type === 'status').map((e) => e.status),
    ['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'],
  );
  assert.equal(quiet.events.at(-1).status, 'DELIVERED');

  const late = await openStream(track, c.token); // opening it again just says it is over
  await waitFor(() => late.closed);
  assert.deepEqual(late.events.map((e) => e.type), ['snapshot', 'end']);
});

test('the rider is not visible before being assigned', async () => {
  const { riders: [rider], restaurants: [r], customers: [c] } = await app.actors({ lat: 20, lng: 77 });
  const order = await app.readyOrder(c, r);
  const stream = await openStream(`${app.url}/api/orders/${order.id}/track`, c.token);
  await app.waitForOffer(rider, order.id);
  await app.ping(rider, { lat: 20, lng: 77 });
  await sleep(1500);
  assert.ok(stream.events.every((e) => e.rider === null && e.location === null));
  stream.close();
});
