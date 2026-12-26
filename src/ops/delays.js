// Why is an order late? No AI here: we compare how long each step took with how long it should take.
// The step that went over by the most is the reason.
import { fromGeo, travelSeconds } from '../lib/geo.js';

export const REASONS = {
  ON_TIME: 'The order is on time.',
  PAYMENT_PENDING: 'The payment took a long time or is not done yet.',
  RESTAURANT_SLOW_TO_ACCEPT: 'The restaurant took a long time to accept the order.',
  KITCHEN_SLOW: 'The restaurant is taking longer than usual to cook the food.',
  NO_RIDER_NEARBY: 'No free rider was close to the restaurant.',
  RIDERS_NOT_ACCEPTING: 'Riders were asked but did not accept in time.',
  RIDER_SLOW_TO_RESTAURANT: 'The rider is taking long to reach the restaurant.',
  RIDER_OFFLINE: 'We have lost contact with the rider.',
  LONG_DELIVERY_TRIP: 'The trip to the customer is taking longer than planned.',
  CANCELLED: 'The order was cancelled.',
  OTHER: 'Several small delays added up.',
};

const minutes = (ms) => Math.round(ms / 60_000);

export function explainDelay(order, eta, { riderOnline = true, now = Date.now() } = {}) {
  const time = (status) => order.history.find((h) => h.status === status)?.at?.getTime();
  const placed = order.created_at.getTime();
  const paid = order.paid_at?.getTime();
  const accepted = time('ACCEPTED');
  const ready = time('READY');
  const assigned = order.assigned_at?.getTime();
  const pickedUp = time('PICKED_UP');
  const delivered = time('DELIVERED');
  const lostRider = order.status !== 'DELIVERED' && !riderOnline;
  const trip = Math.ceil(travelSeconds(fromGeo(order.pickup), fromGeo(order.drop)) / 60);

  if (order.status === 'CANCELLED') return result('CANCELLED', false, 0, []);

  // [step, reason if slow, start, end, allowed minutes]
  const steps = [
    ['payment', 'PAYMENT_PENDING', placed, paid, 3],
    ['restaurant_accept', 'RESTAURANT_SLOW_TO_ACCEPT', paid, accepted, 3],
    ['cooking', 'KITCHEN_SLOW', accepted, ready, order.prep_minutes],
    ['finding_rider', order.missed_offers ? 'RIDERS_NOT_ACCEPTING' : 'NO_RIDER_NEARBY', ready, assigned, 2],
    ['rider_to_restaurant', lostRider ? 'RIDER_OFFLINE' : 'RIDER_SLOW_TO_RESTAURANT', assigned, pickedUp, 10],
    ['trip_to_customer', lostRider ? 'RIDER_OFFLINE' : 'LONG_DELIVERY_TRIP', pickedUp, delivered, trip + 5],
  ]
    .filter(([, , start]) => start) // the step has begun
    .map(([step, reason, start, end, allowed]) => {
      const took = (end ?? now) - start;
      return { step, reason, took_minutes: minutes(took), allowed_minutes: allowed, over: took - allowed * 60_000, done: Boolean(end) };
    });

  const finish = delivered ?? Math.max(now, eta?.at?.getTime() ?? now);
  const lateMs = finish - order.promised_at.getTime();
  const isLate = lateMs > 0;
  const slowest = steps.reduce((a, b) => (b.over > a.over ? b : a));

  let reason = 'ON_TIME';
  if (isLate) reason = slowest.over > 0 ? slowest.reason : 'OTHER';
  return result(reason, isLate, isLate ? Math.max(1, minutes(lateMs)) : 0, steps);
}

function result(reason, isLate, lateBy, steps) {
  return {
    is_late: isLate,
    late_by_minutes: lateBy,
    reason,
    explanation: REASONS[reason],
    steps: steps.map(({ step, took_minutes, allowed_minutes, done }) => ({ step, took_minutes, allowed_minutes, done })),
  };
}
