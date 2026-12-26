import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toGeo } from '../src/lib/geo.js';
import { computeEta, routeSeconds } from '../src/tracking/eta.js';
import { explainDelay } from '../src/ops/delays.js';
import { isLegalMove, STATUSES } from '../src/orders/orderRules.js';

const at = (km) => ({ lat: km / 111.32, lng: 0 });
const now = Date.now();
const ago = (min) => new Date(now - min * 60_000);
const order = (more = {}) => ({
  _id: 'a', status: 'PLACED', pickup: toGeo(at(0)), drop: toGeo(at(4)), prep_minutes: 15, missed_offers: 0,
  created_at: ago(0), promised_at: ago(-45), history: [{ status: 'PLACED', at: ago(0) }], ...more,
});

test('only 7 moves are legal', () => {
  const legal = STATUSES.flatMap((from) => STATUSES.filter((to) => isLegalMove(from, to)).map((to) => `${from}>${to}`));
  assert.deepEqual(legal.sort(), [
    'ACCEPTED>CANCELLED', 'ACCEPTED>READY', 'PICKED_UP>DELIVERED', 'PLACED>ACCEPTED', 'PLACED>CANCELLED', 'READY>CANCELLED', 'READY>PICKED_UP',
  ]);
});

test('the second drop of a batch counts the first stop too', () => {
  const near = order({ _id: 'near', status: 'PICKED_UP', drop: toGeo(at(2)) });
  const far = order({ _id: 'far', status: 'PICKED_UP', drop: toGeo(at(4)) });
  const first = routeSeconds(at(0), [far, near], 'near');
  const second = routeSeconds(at(0), [far, near], 'far');
  assert.ok(Math.abs(first - 468) < 5); // 2 km x 1.3 at 20 km/h
  assert.ok(Math.abs(second - (468 * 2 + 120)) < 10);
});

test('the ETA gets smaller as the order moves on, and is empty at the end', () => {
  const steps = [
    order(),
    order({ status: 'READY' }),
    order({ status: 'PICKED_UP', rider_id: 'r' }),
  ].map((o) => computeEta(o, at(1), [], now).seconds);
  assert.ok(steps[0] > steps[1] && steps[1] > steps[2]);
  assert.equal(computeEta(order({ status: 'DELIVERED' })), null);
});

test('delay reasons', () => {
  const late = (more, options) => explainDelay(order({ promised_at: ago(5), ...more }), null, { now, ...options }).reason;
  const steps = (...list) => list.map(([status, min]) => ({ status, at: ago(min) }));
  const base = { created_at: ago(60) };
  assert.equal(late({ ...base }), 'PAYMENT_PENDING');
  assert.equal(late({ ...base, paid_at: ago(59) }), 'RESTAURANT_SLOW_TO_ACCEPT');
  assert.equal(late({ ...base, paid_at: ago(59), status: 'ACCEPTED', history: steps(['ACCEPTED', 58]) }), 'KITCHEN_SLOW');
  const ready = { ...base, paid_at: ago(59), status: 'READY', history: steps(['ACCEPTED', 58], ['READY', 45]) };
  assert.equal(late(ready), 'NO_RIDER_NEARBY');
  assert.equal(late({ ...ready, missed_offers: 3 }), 'RIDERS_NOT_ACCEPTING');
  assert.equal(late({ ...ready, assigned_at: ago(44) }), 'RIDER_SLOW_TO_RESTAURANT');
  assert.equal(late({ ...ready, assigned_at: ago(44) }, { riderOnline: false }), 'RIDER_OFFLINE');
  const trip = { ...ready, assigned_at: ago(44), status: 'PICKED_UP', history: steps(['ACCEPTED', 58], ['READY', 45], ['PICKED_UP', 40]) };
  assert.equal(late(trip), 'LONG_DELIVERY_TRIP');
  assert.equal(late({ ...trip, promised_at: ago(-5) }), 'ON_TIME');
});
