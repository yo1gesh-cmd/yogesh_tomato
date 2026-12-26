// ETA = when will the food reach the customer?
import { Order } from '../models/index.js';
import { distanceM, fromGeo, travelSeconds } from '../lib/geo.js';
import { getLocations } from '../riders/locationStore.js';

const MIN = 60;
const FIND_RIDER = 5 * MIN; // finding a rider and the rider reaching the restaurant
const AT_RESTAURANT = 2 * MIN; // taking the food
const AT_DOOR = 2 * MIN; // handing over someone else's order on the way
const SPARE = 10 * MIN; // extra time we add to the time we promise

const latest = (order, status) => order.history.findLast((h) => h.status === status)?.at;

// The time we promise when the order is placed. Later than this means "late".
export function firstPromise(now, prepMinutes, pickup, drop) {
  const seconds = prepMinutes * MIN + FIND_RIDER + AT_RESTAURANT + travelSeconds(pickup, drop) + SPARE;
  return new Date(now.getTime() + seconds * 1000);
}

// Walk through the rider's stops: first collect all food, then drop it off, nearest stop first.
// Returns the seconds until targetId is delivered.
export function routeSeconds(start, orders, targetId) {
  let here = start;
  let seconds = 0;
  const goToNearest = (stops) => {
    stops.sort((a, b) => distanceM(here, a.point) - distanceM(here, b.point));
    const stop = stops.shift();
    seconds += travelSeconds(here, stop.point);
    here = stop.point;
    return stop.id;
  };

  const pickups = orders.filter((o) => o.status === 'READY').map((o) => ({ id: String(o._id), point: fromGeo(o.pickup) }));
  while (pickups.length) {
    goToNearest(pickups);
    seconds += AT_RESTAURANT;
  }

  const drops = orders.map((o) => ({ id: String(o._id), point: fromGeo(o.drop) }));
  while (drops.length) {
    if (goToNearest(drops) === String(targetId)) return seconds;
    seconds += AT_DOOR;
  }
  return seconds;
}

function secondsLeft(order, riderPoint, riderOrders, now) {
  const pickup = fromGeo(order.pickup);
  const lastPart = AT_RESTAURANT + travelSeconds(pickup, fromGeo(order.drop));
  const prep = order.prep_minutes * MIN;

  if (order.status === 'PLACED') return prep + FIND_RIDER + lastPart;
  if (order.status === 'ACCEPTED') {
    const cooking = (now - latest(order, 'ACCEPTED')) / 1000;
    return Math.max(prep - cooking, 2 * MIN) + FIND_RIDER + lastPart;
  }
  if (!order.rider_id) return FIND_RIDER + lastPart; // READY, still looking for a rider

  // A rider has it. Follow the rider's real position and all of the rider's stops.
  const others = riderOrders.filter((o) => String(o._id) !== String(order._id));
  return routeSeconds(riderPoint ?? pickup, [order, ...others], order._id);
}

// No database here, so it is easy to test.
export function computeEta(order, riderPoint, riderOrders = [], now = Date.now()) {
  if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return null;
  const seconds = Math.round(secondsLeft(order, riderPoint, riderOrders, now));
  return { seconds, minutes: Math.max(1, Math.ceil(seconds / 60)), at: new Date(now + seconds * 1000) };
}

export const activeOrdersOf = (riderIds) =>
  Order.find({ rider_id: { $in: riderIds }, status: { $in: ['READY', 'PICKED_UP'] } }).lean();

export async function getEta(order) {
  if (!order.rider_id || order.status === 'DELIVERED' || order.status === 'CANCELLED') return computeEta(order);
  const [locations, riderOrders] = await Promise.all([getLocations([order.rider_id]), activeOrdersOf([order.rider_id])]);
  return computeEta(order, locations.get(String(order.rider_id))?.point, riderOrders);
}
