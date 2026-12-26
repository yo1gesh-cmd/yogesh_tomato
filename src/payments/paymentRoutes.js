import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { config } from '../config.js';
import { needLogin, needRole } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { getOrderFor } from '../orders/orderService.js';
import { handleWebhook } from './paymentService.js';
import { sign } from './signature.js';

export const paymentRoutes = Router();

// We need the exact bytes that were signed, so this route reads the raw body.
paymentRoutes.post('/webhook', limit(3000), express.raw({ type: () => true, limit: '100kb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  res.json(await handleWebhook(rawBody, req.get('X-Signature')));
});

// A pretend payment company, for demos. It signs an event and sends it the normal way.
if (config.mockPayments) {
  paymentRoutes.post('/mock/:orderId/pay', needLogin, needRole('customer'), async (req, res) => {
    const order = await getOrderFor(req.user, req.params.orderId);
    const event = {
      id: `evt_${randomUUID()}`,
      type: 'payment.succeeded',
      data: { order_id: String(order._id), amount: order.total },
    };
    const rawBody = Buffer.from(JSON.stringify(event));
    res.json({ event_id: event.id, ...(await handleWebhook(rawBody, sign(rawBody))) });
  });
}
