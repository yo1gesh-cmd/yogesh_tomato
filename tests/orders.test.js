import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

const HERE = { lat: 28.6, lng: 77.2 };
let app; let restaurant; let otherRestaurant; let customer; let stranger; let rider; let admin;
before(async () => {
  app = await startApp();
  const a = await app.actors(HERE, { restaurants: 2, customers: 2 });
  [restaurant, otherRestaurant] = a.restaurants;
  [customer, stranger] = a.customers;
  [rider] = a.riders;
  admin = await app.admin();
});
after(() => app.stop());

test('20 equal requests at once make one order', async () => {
  const answers = await Promise.all(Array.from({ length: 20 }, () => app.order(customer, restaurant, {}, 'same-key')));
  assert.equal(new Set(answers.map((a) => a.body.id)).size, 1);
  assert.equal(answers.filter((a) => a.status === 201).length, 1);
  assert.equal(answers.filter((a) => a.status === 200).length, 19);
  assert.equal(await app.db.collection('orders').countDocuments({ idempotency_key: 'same-key' }), 1);
});

test('key rules: needed, not reusable for another order, separate for each customer', async () => {
  const first = await app.order(customer, restaurant, {}, 'key-1');
  const changed = await app.order(customer, restaurant, { items: [{ name: 'Lassi', quantity: 3 }] }, 'key-1');
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  const other = await app.order(stranger, restaurant, {}, 'key-1');
  assert.equal(other.status, 201);
  assert.notEqual(other.body.id, first.body.id);
  assert.equal((await app.order(customer, restaurant, {}, '')).status, 400);
});

test('the menu price is used, not the price that was sent', async () => {
  const { body } = await app.order(customer, restaurant, { items: [{ name: 'Lassi', quantity: 2, price: 1 }] });
  assert.equal(body.total, 120);
  assert.equal(body.status, 'PLACED');
});

test('a real restaurant refuses items that are not on the menu', async () => {
  const { body } = await app.post('/api/auth/register', null, { role: 'restaurant', name: 'Real', email: 'real@test.com', password: 'password1', location: HERE });
  const real = { id: body.user.id, token: body.token };
  const menu = await app.call('PUT', '/api/restaurants/me/menu', real.token, { items: [{ name: 'Dosa', price: 80.1 }] });
  assert.equal(menu.status, 200);
  assert.equal((await app.order(customer, real, { items: [{ name: 'Pizza', price: 1 }] })).status, 400);
  const good = await app.order(customer, real, { items: [{ menu_item_id: menu.body.menu[0].id, quantity: 3 }] });
  assert.equal(good.body.total, 240.3);
});

test('illegal moves are refused from every status', async () => {
  const tryAll = async (order, bad) => {
    for (const status of bad) {
      const res = await app.status(order, admin, status);
      assert.equal(res.status, 409, `${status} should be refused`);
      assert.equal(res.body.error.code, 'ILLEGAL_TRANSITION');
    }
  };
  const { body: order } = await app.order(customer, restaurant);
  await tryAll(order, ['PLACED', 'READY', 'PICKED_UP', 'DELIVERED']);
  await app.pay(order);
  assert.equal((await app.status(order, restaurant, 'ACCEPTED')).status, 200);
  await tryAll(order, ['PLACED', 'ACCEPTED', 'PICKED_UP', 'DELIVERED']);
  assert.equal((await app.status(order, restaurant, 'READY')).status, 200);
  await tryAll(order, ['PLACED', 'ACCEPTED', 'READY', 'DELIVERED']);
  const offer = await app.waitForOffer(rider, order.id);
  assert.equal((await app.accept(rider, offer)).status, 200);
  assert.equal((await app.status(order, rider, 'PICKED_UP')).status, 200);
  await tryAll(order, ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'CANCELLED']);
  assert.equal((await app.status(order, rider, 'DELIVERED')).status, 200);
  await tryAll(order, ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']);
  assert.equal((await app.status(order, admin, 'EATEN')).status, 400);

  const final = await app.get(`/api/orders/${order.id}`, customer.token);
  assert.deepEqual(final.body.history.map((h) => h.status), ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED']);
});

test('only the right people can see or move an order', async () => {
  const { body: order } = await app.order(customer, restaurant);
  await app.pay(order);
  for (const who of [stranger, otherRestaurant, rider]) {
    assert.equal((await app.get(`/api/orders/${order.id}`, who.token)).status, 403);
    assert.equal((await app.status(order, who, 'CANCELLED')).status, 403);
  }
  assert.equal((await app.status(order, customer, 'ACCEPTED')).status, 403);
});

test('an unpaid order cannot be accepted', async () => {
  const { body: order } = await app.order(customer, restaurant);
  const res = await app.status(order, restaurant, 'ACCEPTED');
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'NOT_PAID');
});

test('cancel rules', async () => {
  const { body: a } = await app.order(customer, restaurant);
  await app.pay(a);
  const cancelled = await app.status(a, customer, 'CANCELLED');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.payment_status, 'REFUND_DUE');

  const b = await app.readyOrder(customer, restaurant);
  assert.equal((await app.status(b, customer, 'CANCELLED')).status, 403); // too late for the customer
  const offer = await app.waitForOffer(rider, b.id);
  const seats = async () => (await app.get(`/api/riders/${rider.id}`, rider.token)).body.free_seats;
  assert.equal(await seats(), 1);
  assert.equal((await app.status(b, admin, 'CANCELLED')).status, 200);
  assert.equal(await seats(), 2); // the rider's seat is free again
  assert.equal((await app.accept(rider, offer)).status, 409);
});

test('10 equal status changes at once: only one works', async () => {
  const { body: order } = await app.order(customer, restaurant);
  await app.pay(order);
  const answers = await Promise.all(Array.from({ length: 10 }, () => app.status(order, restaurant, 'ACCEPTED')));
  assert.equal(answers.filter((a) => a.status === 200).length, 1);
  assert.equal(answers.filter((a) => a.status === 409).length, 9);
});
