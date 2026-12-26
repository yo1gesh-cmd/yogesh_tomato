import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startApp } from './helpers.js';

const HERE = { lat: 28.6, lng: 77.2 };
let app;
before(async () => { app = await startApp(); });
after(() => app.stop());

test('register, log in and read my profile', async () => {
  const rider = { role: 'rider', name: 'Ravi', email: 'Ravi@Test.com', password: 'password1', capacity: 3 };
  const made = await app.post('/api/auth/register', null, rider);
  assert.equal(made.status, 201);
  const login = await app.post('/api/auth/login', null, { email: 'ravi@test.com', password: 'password1' });
  assert.equal(login.status, 200);
  const me = await app.get('/api/auth/me', login.body.token);
  assert.equal(me.body.role, 'rider');
  assert.equal(me.body.password_hash, undefined);
  const profile = await app.get(`/api/riders/${me.body.id}`, login.body.token);
  assert.equal(profile.body.free_seats, 3);
  assert.equal(profile.body.online, false);

  assert.equal((await app.post('/api/auth/register', null, rider)).body.error.code, 'EMAIL_TAKEN');
  assert.equal((await app.post('/api/auth/login', null, { email: 'ravi@test.com', password: 'nope' })).status, 401);
});

test('nobody can register as admin', async () => {
  const res = await app.post('/api/auth/register', null, { role: 'admin', name: 'x', email: 'x@x.com', password: 'password1' });
  assert.equal(res.status, 400);
});

test('every error has the same shape', async () => {
  const { customers: [customer] } = await app.actors(HERE);
  const answers = await Promise.all([
    app.get('/api/orders/123', customer.token), // 404
    app.get('/api/nothing-here'), // 404
    app.get('/api/orders'), // 401
    app.get('/api/orders', 'bad-token'), // 401
    app.get('/api/ops/delays', customer.token), // 403
    app.post('/api/orders', customer.token, '{ broken', { 'Idempotency-Key': 'k' }), // 400
    app.post('/api/orders', customer.token, {}, { 'Idempotency-Key': 'k' }), // 400
    app.post('/api/auth/login', null, { email: { $gt: '' }, password: { $gt: '' } }), // 400, not a login
  ]);
  assert.deepEqual(answers.map((a) => a.status), [404, 404, 401, 401, 403, 400, 400, 400]);
  for (const { body } of answers) {
    assert.deepEqual(Object.keys(body), ['error']);
    assert.equal(typeof body.error.code, 'string');
    assert.equal(typeof body.error.message, 'string');
  }
});

test('riders can only act as themselves', async () => {
  const { riders: [a, b], customers: [customer] } = await app.actors(HERE, { riders: 2 });
  assert.equal((await app.post(`/api/riders/${a.id}/location`, b.token, HERE)).status, 403);
  assert.equal((await app.post(`/api/riders/${a.id}/location`, customer.token, HERE)).status, 403);
  assert.equal((await app.get(`/api/riders/${a.id}/offers`, b.token)).status, 403);
  assert.equal((await app.ping(a, { lat: 91, lng: 0 })).status, 400);
  assert.equal((await app.ping(a, { lat: '28', lng: 77 })).status, 400);
  assert.equal((await app.ping(a, HERE)).status, 200);
});

test('docs are served', async () => {
  assert.equal((await fetch(`${app.url}/docs/`)).status, 200);
  const spec = await app.get('/openapi.json');
  for (const path of ['/api/orders', '/api/orders/{id}/track', '/api/payments/webhook', '/api/support/ask']) {
    assert.ok(spec.body.paths[path], `${path} is missing from the docs`);
  }
});

test('too many requests are stopped', async () => {
  const codes = [];
  for (let i = 0; i < 35; i += 1) codes.push((await app.post('/api/auth/login', null, { email: 'a@b.com', password: 'x' })).status);
  assert.equal(codes.at(-1), 429);
});
