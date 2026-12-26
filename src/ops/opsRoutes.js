import { Router } from 'express';
import { z } from 'zod';
import { Order } from '../models/index.js';
import { needLogin, needRole } from '../lib/auth.js';
import { check } from '../lib/validate.js';
import { getLocations } from '../riders/locationStore.js';
import { getSurge } from '../dispatch/surge.js';
import { activeOrdersOf, computeEta } from '../tracking/eta.js';
import { explainDelay } from './delays.js';

export const opsRoutes = Router();
opsRoutes.use(needLogin, needRole('admin'));

const delaySchema = z.object({
  hours: z.coerce.number().min(1).max(168).default(24),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

// Late orders, grouped by reason. Looks at the newest orders first.
opsRoutes.get('/delays', async (req, res) => {
  const { hours, limit } = check(delaySchema, req.query);
  const orders = await Order.find({ created_at: { $gte: new Date(Date.now() - hours * 3600_000) } })
    .sort({ created_at: -1 })
    .limit(limit)
    .lean();

  const riderIds = [...new Set(orders.filter((o) => o.rider_id).map((o) => String(o.rider_id)))];
  const [locations, active] = await Promise.all([getLocations(riderIds), activeOrdersOf(riderIds)]);

  const byReason = {};
  const late = [];
  for (const order of orders) {
    const location = locations.get(String(order.rider_id));
    const sameRider = active.filter((o) => String(o.rider_id) === String(order.rider_id));
    const eta = computeEta(order, location?.point, sameRider);
    const delay = explainDelay(order, eta, { riderOnline: !order.rider_id || Boolean(location?.online) });
    if (!delay.is_late) continue;
    byReason[delay.reason] = (byReason[delay.reason] || 0) + 1;
    late.push({ order_id: String(order._id), status: order.status, ...delay });
  }
  res.json({ orders_checked: orders.length, late_orders: late.length, by_reason: byReason, orders: late });
});

const placeSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

opsRoutes.get('/surge', async (req, res) => {
  res.json(await getSurge(check(placeSchema, req.query)));
});
