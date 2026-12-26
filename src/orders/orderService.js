import { createHash } from 'node:crypto';
import { Job, Offer, Order, Restaurant, Rider, User } from '../models/index.js';
import { inTransaction } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { checkId } from '../lib/validate.js';
import { fromGeo, toGeo } from '../lib/geo.js';
import { canSee, isLegalMove, mayMove } from './orderRules.js';
import { addJob, wakeWorker } from '../dispatch/queue.js';
import { firstPromise } from '../tracking/eta.js';
import { orderChanged } from '../tracking/tracker.js';

const TEST_ITEM_PRICE = 100;

// Prices come from the restaurant's menu, never from the customer.
// Only test restaurants (open_menu) accept items and prices sent in the request.
function priceItems(restaurant, wanted) {
  return wanted.map((item, index) => {
    const onMenu = restaurant.menu.find(
      (m) => String(m._id) === item.menu_item_id || (item.name && m.name.toLowerCase() === item.name.toLowerCase()),
    );
    if (onMenu) return { name: onMenu.name, price: onMenu.price, quantity: item.quantity };
    if (restaurant.open_menu) {
      return { name: item.name || 'Test item', price: item.price ?? TEST_ITEM_PRICE, quantity: item.quantity };
    }
    throw badRequest('Some items are not on the menu', [{ field: `items.${index}`, message: 'Not on the menu' }]);
  });
}

// Add up in paise (whole numbers) so that decimals cannot go wrong.
const addUp = (items) => items.reduce((sum, i) => sum + Math.round(i.price * 100) * i.quantity, 0) / 100;

function sameRequestOrFail(order, hash) {
  if (order.request_hash !== hash) {
    throw conflict('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different order');
  }
  return { order, isNew: false };
}

// Safe to call many times with the same key: only one order is ever made.
export async function createOrder(customerId, key, input) {
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const mine = { customer_id: customerId, idempotency_key: key };

  const existing = await Order.findOne(mine).lean();
  if (existing) return sameRequestOrFail(existing, hash);

  const restaurant = await Restaurant.findById(checkId(input.restaurant_id, 'Restaurant')).lean();
  if (!restaurant) throw notFound('Restaurant');

  const drop = input.drop ? toGeo(input.drop) : (await User.findById(customerId).lean())?.address;
  if (!drop) throw badRequest('Some fields are missing or wrong', [{ field: 'drop', message: 'Send drop as { lat, lng }' }]);

  const items = priceItems(restaurant, input.items);
  const now = new Date();
  const fields = {
    ...mine,
    request_hash: hash,
    restaurant_id: restaurant._id,
    items,
    total: addUp(items),
    pickup: restaurant.location,
    drop,
    prep_minutes: restaurant.prep_minutes,
    promised_at: firstPromise(now, restaurant.prep_minutes, fromGeo(restaurant.location), fromGeo(drop)),
    history: [{ status: 'PLACED', at: now, by: 'customer' }],
    created_at: now,
  };

  try {
    return { order: (await Order.create(fields)).toObject(), isNew: true };
  } catch (err) {
    if (err.code !== 11000) throw err;
    // The same request arrived twice at the same moment and the other one won.
    return sameRequestOrFail(await Order.findOne(mine).lean(), hash);
  }
}

export async function getOrderFor(user, orderId) {
  const order = await Order.findById(checkId(orderId, 'Order')).lean();
  if (!order) throw notFound('Order');
  if (!canSee(order, user)) throw forbidden('This is not your order');
  return order;
}

export async function changeStatus(user, orderId, to) {
  checkId(orderId, 'Order');

  const updated = await inTransaction(async (session) => {
    const order = await Order.findById(orderId).session(session).lean();
    if (!order) throw notFound('Order');
    if (!canSee(order, user)) throw forbidden('This is not your order');

    const from = order.status;
    if (!isLegalMove(from, to)) throw conflict('ILLEGAL_TRANSITION', `An order cannot go from ${from} to ${to}`);
    if (!mayMove(user.role, from, to)) throw forbidden(`A ${user.role} cannot move an order from ${from} to ${to}`);
    if (to === 'ACCEPTED' && order.payment_status !== 'PAID') {
      throw conflict('NOT_PAID', 'This order cannot be accepted before it is paid');
    }
    if (to === 'PICKED_UP') {
      if (!order.rider_id) throw conflict('NO_RIDER', 'No rider has accepted this order yet');
      if (user.role === 'rider' && String(order.rider_id) !== user.id) throw forbidden('Accept the offer first');
    }

    const change = { status: to };
    if (to === 'CANCELLED') {
      if (order.payment_status === 'PAID') change.payment_status = 'REFUND_DUE';
      Object.assign(change, { offer_id: null, offer_rider_id: null });
    }

    // "status: from" makes sure nobody else moved the order in between.
    const saved = await Order.findOneAndUpdate(
      { _id: order._id, status: from },
      { $set: change, $push: { history: { status: to, at: new Date(), by: user.role } } },
      { returnDocument: 'after', session },
    ).lean();
    if (!saved) throw conflict('ORDER_CHANGED', 'The order was changed by someone else. Please try again');

    if (to === 'READY') await addJob(order._id, session);

    if (to === 'CANCELLED' && from === 'READY') {
      if (order.offer_id) await Offer.updateOne({ _id: order.offer_id }, { $set: { status: 'CANCELLED' } }, { session });
      await Job.deleteOne({ _id: order._id }, { session });
    }

    // The order has ended, so the rider gets the seat back.
    // An open offer also holds a seat.
    const seatHolder = order.rider_id || order.offer_rider_id;
    if ((to === 'DELIVERED' || to === 'CANCELLED') && seatHolder) {
      await Rider.updateOne({ _id: seatHolder }, { $inc: { free_seats: 1 } }, { session });
    }
    return saved;
  });

  if (to === 'READY') wakeWorker();
  orderChanged(orderId);
  return updated;
}
