import { z } from 'zod';
import { Order, PaymentEvent } from '../models/index.js';
import { inTransaction } from '../db.js';
import { ApiError, badRequest, notFound } from '../lib/errors.js';
import { check, checkId } from '../lib/validate.js';
import { checkSignature } from './signature.js';

const eventSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  data: z.object({}).loose().optional(),
});
const paymentSchema = z.object({
  data: z.object({ order_id: z.string(), amount: z.number().min(0) }),
});

const paise = (rupees) => Math.round(rupees * 100);

export async function handleWebhook(rawBody, signatureHeader) {
  checkSignature(signatureHeader, rawBody); // first, before we trust anything in the body

  let json;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw badRequest('Body is not valid JSON');
  }
  const event = check(eventSchema, json);

  if (event.type !== 'payment.succeeded' && event.type !== 'payment.failed') {
    return { received: true, ignored: true };
  }
  const { order_id: orderId, amount } = check(paymentSchema, json).data;
  checkId(orderId, 'Order');

  if (await PaymentEvent.exists({ _id: event.id })) return { received: true, duplicate: true };

  try {
    await inTransaction(async (session) => {
      const order = await Order.findById(orderId).session(session).lean();
      if (!order) throw notFound('Order');
      if (event.type === 'payment.succeeded' && paise(amount) !== paise(order.total)) {
        throw new ApiError(422, 'WRONG_AMOUNT', `The order total is ${order.total}, not ${amount}`);
      }

      // The event id is the _id, so the same event can never be saved twice.
      await PaymentEvent.create([{ _id: event.id, type: event.type, order_id: orderId, amount }], { session });

      if (event.type === 'payment.failed') {
        await Order.updateOne({ _id: orderId, payment_status: 'PENDING' }, { $set: { payment_status: 'FAILED' } }, { session });
        return;
      }
      // Paid after it was cancelled? Then the money must go back.
      const payment_status = order.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID';
      await Order.updateOne(
        { _id: orderId, payment_status: { $in: ['PENDING', 'FAILED'] } },
        { $set: { payment_status, paid_at: new Date() } },
        { session },
      );
    });
  } catch (err) {
    if (err.code === 11000) return { received: true, duplicate: true }; // the same event, at the same moment
    throw err;
  }
  return { received: true, duplicate: false };
}
