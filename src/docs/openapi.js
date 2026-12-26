// The API description shown at /docs. Written by hand so it stays readable.
import { REASONS } from '../ops/delays.js';
import { STATUSES } from '../orders/orderRules.js';

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, example) => ({ content: { 'application/json': { schema, ...(example && { example }) } } });
const ok = (description, schema) => ({ description, ...(schema && json(schema)) });
const body = (schema, example) => ({ required: true, ...json(schema, example) });
const object = (properties, required) => ({ type: 'object', properties, ...(required && { required }) });
const list = (items) => ({ type: 'array', items });
const text = { type: 'string' };
const number = { type: 'number' };
const whole = { type: 'integer' };
const yesNo = { type: 'boolean' };
const date = { type: 'string', format: 'date-time' };
const maybe = (schema) => ({ ...schema, nullable: true });

const inPath = (name) => ({ name, in: 'path', required: true, schema: text });
const inQuery = (name, schema, description) => ({ name, in: 'query', schema, description });

const ERRORS = {
  400: 'Some fields are missing or wrong',
  401: 'No token, or a bad one',
  403: 'You may not do this',
  404: 'Not found',
  409: 'Does not fit the current state',
  422: 'The amount is wrong',
  429: 'Too many requests',
};
const errors = (...codes) => Object.fromEntries([...codes, 429].map((c) => [c, ok(ERRORS[c], ref('Error'))]));
const open = { security: [] }; // no token needed

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato API',
    version: '1.0.0',
    description: [
      'Food delivery backend. Log in, copy the token, press **Authorize** and paste it.',
      '',
      'Order steps: `PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED`, or `CANCELLED` before pick up.',
      '',
      'Every error looks like `{ "error": { "code", "message", "details" } }`.',
    ].join('\n'),
  },
  servers: [{ url: '/' }],
  security: [{ token: [] }],
  tags: ['Auth', 'Restaurants', 'Orders', 'Riders', 'Payments', 'Support', 'Ops', 'Test hooks'].map((name) => ({ name })),
  components: {
    securitySchemes: { token: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: object({
        error: object({ code: text, message: text, details: list(object({ field: text, message: text })) }, ['code', 'message']),
      }, ['error']),
      Point: object({ lat: { ...number, example: 28.6139 }, lng: { ...number, example: 77.209 } }, ['lat', 'lng']),
      Status: { type: 'string', enum: STATUSES },
      Order: object({
        id: text,
        status: ref('Status'),
        total: number,
        items: list(object({ name: text, price: number, quantity: whole })),
        customer_id: text,
        restaurant_id: text,
        rider_id: maybe(text),
        payment_status: { type: 'string', enum: ['PENDING', 'FAILED', 'PAID', 'REFUND_DUE'] },
        pickup: ref('Point'),
        drop: ref('Point'),
        batched_with: { ...maybe(text), description: 'The other order the same rider carries on this route' },
        eta_minutes: maybe(whole),
        eta_at: maybe(date),
        promised_at: date,
        assigned_at: maybe(date),
        created_at: date,
        history: list(object({ status: ref('Status'), at: date, by: text })),
      }, ['id', 'status', 'total']),
      Login: object({ token: text, user: object({ id: text, name: text, role: text }) }),
      Restaurant: object({
        id: text, name: text, location: ref('Point'), prep_minutes: whole, menu: list(object({ id: text, name: text, price: number })),
      }),
    },
  },
  paths: {
    '/api/auth/register': {
      post: {
        ...open,
        tags: ['Auth'],
        summary: 'Make an account (customer, restaurant or rider)',
        description: 'A restaurant must send `location`. A customer may send `address`. A rider may send `capacity` (1 to 5, normally 2).',
        requestBody: body(
          object({
            role: { type: 'string', enum: ['customer', 'restaurant', 'rider'] }, name: text, email: text, password: { ...text, minLength: 8 },
            location: ref('Point'), address: ref('Point'), capacity: whole,
          }, ['role', 'name', 'email', 'password']),
          { role: 'customer', name: 'Asha', email: 'asha@example.com', password: 'at-least-8-letters', address: { lat: 28.62, lng: 77.21 } },
        ),
        responses: { 201: ok('Account made', ref('Login')), ...errors(400, 409) },
      },
    },
    '/api/auth/login': {
      post: {
        ...open,
        tags: ['Auth'],
        summary: 'Log in',
        requestBody: body(object({ email: text, password: text }, ['email', 'password'])),
        responses: { 200: ok('Logged in', ref('Login')), ...errors(400, 401) },
      },
    },
    '/api/auth/me': {
      get: { tags: ['Auth'], summary: 'Who am I?', responses: { 200: ok('Your profile'), ...errors(401, 404) } },
    },

    '/api/restaurants': {
      get: { ...open, tags: ['Restaurants'], summary: 'Restaurants and their menus', responses: { 200: ok('List', object({ restaurants: list(ref('Restaurant')) })) } },
    },
    '/api/restaurants/{id}': {
      get: { ...open, tags: ['Restaurants'], summary: 'One restaurant', parameters: [inPath('id')], responses: { 200: ok('Restaurant', ref('Restaurant')), ...errors(404) } },
    },
    '/api/restaurants/me/menu': {
      put: {
        tags: ['Restaurants'],
        summary: 'Replace my menu (restaurant)',
        requestBody: body(object({ items: list(object({ name: text, price: number }, ['name', 'price'])), prep_minutes: whole }, ['items'])),
        responses: { 200: ok('Saved', ref('Restaurant')), ...errors(400, 401, 403) },
      },
    },

    '/api/orders': {
      post: {
        tags: ['Orders'],
        summary: 'Place an order (customer)',
        description: [
          'Send the same `Idempotency-Key` again and you get the same order back (200), never a second one.',
          'Using the key for a different order gives 409.',
          '',
          'Prices come from the menu. If `drop` is left out, the saved address is used.',
          'Test restaurants also take items that are not on the menu, with your own `price`.',
        ].join('\n'),
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { ...text, maxLength: 200 } }],
        requestBody: body(
          object({
            restaurant_id: text,
            items: list(object({ menu_item_id: text, name: text, quantity: { ...whole, default: 1 }, price: number })),
            drop: ref('Point'),
          }, ['restaurant_id', 'items']),
          { restaurant_id: 'restaurant id', items: [{ name: 'Veg Biryani', quantity: 2 }], drop: { lat: 28.62, lng: 77.21 } },
        ),
        responses: { 201: ok('Order made', ref('Order')), 200: ok('Same key as before: the first order', ref('Order')), ...errors(400, 401, 403, 404, 409) },
      },
      get: {
        tags: ['Orders'],
        summary: 'My orders, newest first',
        parameters: [inQuery('status', ref('Status')), inQuery('limit', whole)],
        responses: { 200: ok('List', object({ orders: list(ref('Order')) })), ...errors(400, 401) },
      },
    },
    '/api/orders/{id}': {
      get: { tags: ['Orders'], summary: 'One order, with ETA', parameters: [inPath('id')], responses: { 200: ok('Order', ref('Order')), ...errors(401, 403, 404) } },
    },
    '/api/orders/{id}/status': {
      post: {
        tags: ['Orders'],
        summary: 'Move an order to its next status',
        description: [
          '| Move | Who |', '|---|---|',
          '| PLACED to ACCEPTED (only when paid) | restaurant |',
          '| ACCEPTED to READY | restaurant |',
          '| READY to PICKED_UP | the assigned rider |',
          '| PICKED_UP to DELIVERED | the assigned rider |',
          '| PLACED or ACCEPTED to CANCELLED | customer, restaurant |',
          '| READY to CANCELLED | admin |',
          '', 'An admin can make every move in this table. Everything else gives 409.',
        ].join('\n'),
        parameters: [inPath('id')],
        requestBody: body(object({ status: ref('Status') }, ['status']), { status: 'ACCEPTED' }),
        responses: { 200: ok('Order', ref('Order')), ...errors(400, 401, 403, 404, 409) },
      },
    },
    '/api/orders/{id}/track': {
      get: {
        tags: ['Orders'],
        summary: 'Live tracking (SSE)',
        description: [
          'Keep this request open. Events: `snapshot` (first), `status`, `rider_assigned`, `location`, `eta`, `end` (last).',
          'Every event has the same fields: `type, order_id, status, rider, location, eta_minutes, eta_seconds, eta_at, at`.',
          '', 'A browser `EventSource` cannot send headers, so `?token=` works too.',
        ].join('\n'),
        parameters: [inPath('id'), inQuery('token', text, 'Your token, if you cannot send the header')],
        responses: { 200: { description: 'Event stream', content: { 'text/event-stream': { schema: text } } }, ...errors(401, 403, 404) },
      },
    },

    '/api/riders/{id}': {
      get: { tags: ['Riders'], summary: 'Rider profile, seats and online state', parameters: [inPath('id')], responses: { 200: ok('Rider'), ...errors(401, 403, 404) } },
    },
    '/api/riders/{id}/location': {
      post: {
        tags: ['Riders'],
        summary: 'Send my location (every 5 seconds)',
        description: 'After 60 seconds without a ping the rider counts as offline and gets no offers.',
        parameters: [inPath('id')],
        requestBody: body(ref('Point')),
        responses: { 200: ok('Saved', object({ ok: yesNo })), ...errors(400, 401, 403) },
      },
    },
    '/api/riders/{id}/offers': {
      get: {
        tags: ['Riders'],
        summary: 'My open offers',
        parameters: [inPath('id')],
        responses: {
          200: ok('Offers', object({
            offers: list(object({ offer_id: text, order_id: text, distance_m: whole, batched_with: maybe(text), expires_at: date }, ['offer_id', 'order_id'])),
          })),
          ...errors(401, 403),
        },
      },
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        tags: ['Riders'],
        summary: 'Accept an offer within 30 seconds',
        description: 'Too late gives 409 `OFFER_EXPIRED`. Accepting again after you have won is fine and gives the same answer.',
        parameters: [inPath('id'), inPath('offerId')],
        responses: { 200: ok('The order is yours', object({ accepted: yesNo, offer_id: text, order_id: text, order: ref('Order') })), ...errors(401, 403, 404, 409) },
      },
    },
    '/api/riders/{id}/offers/{offerId}/reject': {
      post: {
        tags: ['Riders'],
        summary: 'Say no, so the next rider is asked at once',
        parameters: [inPath('id'), inPath('offerId')],
        responses: { 200: ok('Rejected'), ...errors(401, 403, 404, 409) },
      },
    },

    '/api/payments/webhook': {
      post: {
        ...open,
        tags: ['Payments'],
        summary: 'Signed event from the payment company',
        description: [
          'Header: `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.',
          'A wrong signature, or one older than 5 minutes, gives 401.',
          'The same event id again gives 200 with `duplicate: true` and changes nothing.',
        ].join('\n'),
        parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: text }],
        requestBody: body(
          object({ id: text, type: text, data: object({ order_id: text, amount: number }) }, ['id', 'type', 'data']),
          { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'order id', amount: 360 } },
        ),
        responses: { 200: ok('Received', object({ received: yesNo, duplicate: yesNo })), ...errors(400, 401, 404, 422) },
      },
    },
    '/api/payments/mock/{orderId}/pay': {
      post: {
        tags: ['Payments'],
        summary: 'Pretend to pay (customer, only when MOCK_PAYMENTS=true)',
        parameters: [inPath('orderId')],
        responses: { 200: ok('A signed event was sent'), ...errors(401, 403, 404) },
      },
    },

    '/api/support/ask': {
      post: {
        tags: ['Support'],
        summary: 'Ask "where is my order?" or "why is it late?"',
        description: 'Without `order_id`, your newest open order is used. The answer always comes from real order data.',
        requestBody: body(object({ question: text, order_id: text }, ['question']), { question: 'Why is my order late?' }),
        responses: {
          200: ok('Answer', object({
            answer: text,
            order_id: maybe(text),
            status: ref('Status'),
            eta_minutes: maybe(whole),
            delay: maybe(object({ is_late: yesNo, late_by_minutes: whole, reason: { type: 'string', enum: Object.keys(REASONS) } })),
            tools_used: list(text),
            answered_by: { type: 'string', enum: ['ai', 'rules'] },
          })),
          ...errors(400, 401, 403, 404),
        },
      },
    },

    '/api/ops/delays': {
      get: {
        tags: ['Ops'],
        summary: 'Late orders grouped by reason (admin)',
        parameters: [inQuery('hours', number, 'How far back, normally 24'), inQuery('limit', whole, 'Most orders to check, up to 1000')],
        responses: { 200: ok('Report'), ...errors(400, 401, 403) },
      },
    },
    '/api/ops/surge': {
      get: {
        tags: ['Ops'],
        summary: 'How busy is this place? (admin)',
        parameters: [{ ...inQuery('lat', number), required: true }, { ...inQuery('lng', number), required: true }],
        responses: { 200: ok('Surge'), ...errors(400, 401, 403) },
      },
    },

    '/api/eval/actors': {
      post: {
        ...open,
        tags: ['Test hooks'],
        summary: 'Make test users with tokens (only when EVAL_HOOKS=true)',
        requestBody: body(
          object({ riders: whole, restaurants: whole, customers: whole, near: ref('Point'), rider_capacity: whole }),
          { riders: 2, restaurants: 1, customers: 1, near: { lat: 28.6139, lng: 77.209 }, rider_capacity: 2 },
        ),
        responses: {
          201: ok('Made', object({
            riders: list(object({ id: text, token: text, capacity: whole })),
            restaurants: list(object({ id: text, token: text })),
            customers: list(object({ id: text, token: text })),
          })),
          ...errors(400),
        },
      },
    },
  },
};
