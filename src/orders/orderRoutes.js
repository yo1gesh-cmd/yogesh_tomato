import { Router } from 'express';
import { z } from 'zod';
import { Order } from '../models/index.js';
import { needLogin, needLoginForStream, needRole } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { check, point } from '../lib/validate.js';
import { badRequest } from '../lib/errors.js';
import { STATUSES } from './orderRules.js';
import { changeStatus, createOrder, getOrderFor } from './orderService.js';
import { orderView } from './orderView.js';
import { getEta } from '../tracking/eta.js';
import { startStream } from '../tracking/tracker.js';

export const orderRoutes = Router();

const itemSchema = z
  .object({
    menu_item_id: z.string().max(100).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    price: z.number().min(0).max(100_000).optional(),
    quantity: z.number().int().min(1).max(50).default(1),
  })
  .refine((item) => item.menu_item_id || item.name, { message: 'Send menu_item_id or name' });

const newOrderSchema = z.object({
  restaurant_id: z.string(),
  items: z.array(itemSchema).min(1).max(50),
  drop: point.optional(),
});

// Accept a few other common names for the same fields.
function tidyNewOrder(body) {
  if (!body || typeof body !== 'object') return body;
  const items = Array.isArray(body.items)
    ? body.items.map((i) => (i && typeof i === 'object' ? { ...i, quantity: i.quantity ?? i.qty } : i))
    : body.items;
  return {
    restaurant_id: body.restaurant_id ?? body.restaurantId,
    items,
    drop: body.drop ?? body.dropoff ?? body.delivery_location ?? body.location,
  };
}

const statusSchema = z.object({ status: z.string().trim().toUpperCase().pipe(z.enum(STATUSES)) });
const listSchema = z.object({
  status: z.enum(STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

orderRoutes.post('/', needLogin, limit(600), needRole('customer'), async (req, res) => {
  const key = (req.get('Idempotency-Key') || '').trim();
  if (!key || key.length > 200) {
    throw badRequest('Send an Idempotency-Key header (1 to 200 characters)', [
      { field: 'Idempotency-Key', message: 'Missing or too long' },
    ]);
  }
  const input = check(newOrderSchema, tidyNewOrder(req.body));
  const { order, isNew } = await createOrder(req.user.id, key, input);
  if (!isNew) res.set('Idempotency-Replayed', 'true');
  res.status(isNew ? 201 : 200).json(orderView(order, await getEta(order)));
});

orderRoutes.get('/', needLogin, async (req, res) => {
  const { status, limit: max } = check(listSchema, req.query);
  const filter = status ? { status } : {};
  if (req.user.role !== 'admin') filter[`${req.user.role}_id`] = req.user.id;
  const orders = await Order.find(filter).sort({ created_at: -1 }).limit(max).lean();
  res.json({ orders: orders.map((o) => orderView(o)) });
});

orderRoutes.get('/:id', needLogin, async (req, res) => {
  const order = await getOrderFor(req.user, req.params.id);
  res.json(orderView(order, await getEta(order)));
});

orderRoutes.post('/:id/status', needLogin, async (req, res) => {
  const { status } = check(statusSchema, req.body);
  const order = await changeStatus(req.user, req.params.id, status);
  res.json(orderView(order, await getEta(order)));
});

orderRoutes.get('/:id/track', needLoginForStream, async (req, res) => {
  const order = await getOrderFor(req.user, req.params.id);
  await startStream(order, req, res);
});
