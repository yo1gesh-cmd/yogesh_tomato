// Dispatch races. Two copies of the server share one database, so in-memory luck cannot help.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import mongoose from 'mongoose';
import { sleep, startApp, waitFor } from './helpers.js';

const north = (p, metres) => ({ lat: p.lat + metres / 111_320, lng: p.lng });
let app; let admin;
before(async () => {
  app = await startApp({ OFFER_SECONDS: '3', RIDER_OFFLINE_SECONDS: '60' }, 2);
  admin = await app.admin();
});
after(() => app.stop());

// Put a rider somewhere and wait until it is saved in the database.
async function place(rider, point) {
  await app.ping(rider, point);
  const locations = app.db.collection('rider_locations');
  const _id = new mongoose.Types.ObjectId(rider.id);
  await waitFor(async () => (await locations.findOne({ _id })).location.coordinates[1] === point.lat);
}
const seatsOf = async (rider) => (await app.get(`/api/riders/${rider.id}`, admin)).body.free_seats;

// Each test uses its own city, so riders do not mix.
describe('dispatch', () => {
  test('the nearest rider is asked first, then the next one after a timeout', async () => {
    const { riders: [near, far], restaurants: [r], customers: [c] } = await app.actors({ lat: 10, lng: 10 }, { riders: 2 });
    const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
    await place(near, north(location, 200));
    await place(far, north(location, 1500));

    const order = await app.readyOrder(c, r);
    const offer = await app.waitForOffer(near, order.id, 3000);
    assert.equal((await app.offers(far)).length, 0);

    const second = await app.waitForOffer(far, order.id, 6000);
    assert.equal((await app.offers(near)).length, 0);
    const late = await app.accept(near, offer);
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'OFFER_EXPIRED');
    assert.equal(await seatsOf(near), 2);

    assert.equal((await app.accept(far, second)).status, 200);
    assert.equal((await app.get(`/api/orders/${order.id}`, c.token)).body.rider_id, far.id);
  });

  test('saying no moves the order on at once, and a lone rider is asked again', async () => {
    const { riders: [rider], restaurants: [r], customers: [c] } = await app.actors({ lat: 11, lng: 10 });
    const order = await app.readyOrder(c, r);
    const offer = await app.waitForOffer(rider, order.id);
    assert.equal((await app.post(`/api/riders/${rider.id}/offers/${offer.offer_id}/reject`, rider.token)).status, 200);
    const again = await app.waitForOffer(rider, order.id, 6000);
    assert.notEqual(again.offer_id, offer.offer_id);
  });

  test('riders outside the radius are not asked', async () => {
    const { riders: [rider], restaurants: [r], customers: [c] } = await app.actors({ lat: 12, lng: 10 });
    const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
    await place(rider, north(location, 9000));
    const order = await app.readyOrder(c, r);
    await sleep(1500);
    assert.equal((await app.offers(rider)).length, 0);
    await place(rider, north(location, 1000)); // comes closer
    await app.waitForOffer(rider, order.id);
  });

  test('30 accepts at once, by the right and wrong riders: one winner', async () => {
    const { riders, restaurants: [r], customers: [c] } = await app.actors({ lat: 13, lng: 10 }, { riders: 5 });
    const order = await app.readyOrder(c, r);
    const { rider, offer } = await waitFor(async () => {
      for (const x of riders) for (const o of await app.offers(x)) return { rider: x, offer: o };
      return null;
    });
    const answers = await Promise.all(
      Array.from({ length: 30 }, async (_, i) => ({ who: riders[i % 5].id, res: await app.accept(riders[i % 5], offer, i) })),
    );
    for (const { who, res } of answers) assert.equal(res.status, who === rider.id ? 200 : 403);
    assert.equal((await app.get(`/api/orders/${order.id}`, c.token)).body.rider_id, rider.id);
    assert.equal(await seatsOf(rider), 1); // one seat taken, not six
  });

  test('accept against timeout: always exactly one result', async () => {
    const n = 12;
    const { riders, restaurants: [r], customers: [c] } = await app.actors({ lat: 14, lng: 10 }, { riders: n, rider_capacity: 1 });
    await Promise.all(Array.from({ length: n }, () => app.readyOrder(c, r)));
    const pairs = await waitFor(async () => {
      const lists = await Promise.all(riders.map(async (x) => (await app.offers(x)).map((offer) => ({ rider: x, offer }))));
      return lists.flat().length === n && lists.flat();
    }, 10_000, 'all offers');

    // Every accept lands right around the moment its offer times out.
    const answers = await Promise.all(pairs.map(async ({ rider, offer }, i) => {
      await sleep(Math.max(0, new Date(offer.expires_at) - Date.now() + (i - n / 2) * 15));
      return { rider, offer, res: await app.accept(rider, offer, i) };
    }));
    for (const { rider, offer, res } of answers) {
      if (res.status === 200) {
        const { body } = await app.get(`/api/orders/${offer.order_id}`, admin);
        assert.equal(body.rider_id, rider.id);
      } else assert.equal(res.status, 409);
    }
  });

  test('60 orders against 10 riders: never over capacity, never two riders', async () => {
    const { riders, restaurants, customers } = await app.actors({ lat: 15, lng: 10 }, { riders: 10, restaurants: 3, customers: 6 });
    const orders = await Promise.all(Array.from({ length: 60 }, (_, i) => app.readyOrder(customers[i % 6], restaurants[i % 3])));
    const winners = new Map(orders.map((o) => [o.id, new Set()]));

    const end = Date.now() + 5000;
    await Promise.all(riders.map(async (rider, i) => {
      while (Date.now() < end) {
        for (const offer of await app.offers(rider)) {
          const [a, b] = await Promise.all([app.accept(rider, offer, i), app.accept(rider, offer, i + 1)]);
          if (a.status === 200 || b.status === 200) winners.get(offer.order_id).add(rider.id);
        }
        await sleep(50);
      }
    }));

    assert.equal([...winners.values()].filter((w) => w.size > 1).length, 0);
    assert.equal([...winners.values()].filter((w) => w.size === 1).length, 20); // 10 riders x 2 seats, all used
    for (const rider of riders) {
      const mine = [...winners.values()].filter((w) => w.has(rider.id)).length;
      assert.equal(mine, 2);
      assert.equal(await seatsOf(rider), 0);
    }

    // Deliver one order: the seat opens and exactly one waiting order takes it.
    const [orderId, [riderId]] = [...winners].find(([, w]) => w.size === 1);
    const rider = riders.find((x) => x.id === riderId);
    await app.status({ id: orderId }, rider, 'PICKED_UP');
    await app.status({ id: orderId }, rider, 'DELIVERED');
    await app.waitForOffer(rider);
    assert.equal((await app.offers(rider)).length, 1);
  });

  test('batching: a rider already going there gets the second order on the same route', async () => {
    const { riders: [first, nearer], restaurants: [r], customers: [c] } = await app.actors({ lat: 16, lng: 10 }, { riders: 2 });
    const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
    await place(first, north(location, 600));
    await place(nearer, north(location, 5900));
    const drop = north(location, 3000);
    const a = await app.readyOrder(c, r, { drop });
    await app.accept(first, await app.waitForOffer(first, a.id));

    await place(nearer, north(location, 100)); // now a bit closer than the first rider
    const b = await app.readyOrder(c, r, { drop: north(drop, 400) });
    const offer = await app.waitForOffer(first, b.id);
    assert.equal(offer.batched_with, a.id);
    const { body } = await app.accept(first, offer);
    assert.equal(body.order.batched_with, a.id);

    const d = await app.readyOrder(c, r, { drop }); // the first rider is full now
    await app.waitForOffer(nearer, d.id);
  });

  test('surge: when it is busy the search circle grows', async () => {
    const { riders: [rider], restaurants: [r], customers: [c] } = await app.actors({ lat: 17, lng: 10 });
    const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
    await place(rider, north(location, 6500)); // outside 5 km, inside 8 km
    await Promise.all([1, 2, 3].map(() => app.readyOrder(c, r)));
    await app.waitForOffer(rider, null, 8000);
    const surge = await app.get(`/api/ops/surge?lat=${location.lat}&lng=${location.lng}`, admin);
    assert.equal(surge.status, 200);
  });
});

test('a rider who has just gone silent is asked last', async () => {
  const { riders: [silent, active], restaurants: [r], customers: [c] } = await app.actors({ lat: 19, lng: 10 }, { riders: 2 });
  const { body: { location } } = await app.get(`/api/restaurants/${r.id}`);
  await place(active, north(location, 2000));
  await app.db.collection('rider_locations').updateOne(
    { _id: new mongoose.Types.ObjectId(silent.id) },
    { $set: { last_ping_at: new Date(Date.now() - 20_000), 'location.coordinates': [location.lng, location.lat] } },
  );
  const first = await app.readyOrder(c, r);
  await app.accept(active, await app.waitForOffer(active, first.id)); // farther away, but surely there
  const second = await app.readyOrder(c, r);
  await app.accept(active, await app.waitForOffer(active, second.id));
  const third = await app.readyOrder(c, r); // the active rider is full, so now the silent one is asked
  await app.waitForOffer(silent, third.id);
});

test('a silent rider goes offline and gets no offers', async () => {
  const quick = await startApp({ RIDER_OFFLINE_SECONDS: '2' });
  try {
    const { riders: [rider], restaurants: [r], customers: [c] } = await quick.actors({ lat: 18, lng: 10 });
    await sleep(2300);
    assert.equal((await quick.get(`/api/riders/${rider.id}`, rider.token)).body.online, false);
    const order = await quick.readyOrder(c, r);
    await sleep(1000);
    assert.equal((await quick.offers(rider)).length, 0);
    await quick.ping(rider, { lat: 18, lng: 10 }); // back again
    await quick.waitForOffer(rider, order.id);
  } finally {
    await quick.stop();
  }
});
