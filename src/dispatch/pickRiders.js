import { config } from '../config.js';
import { Order } from '../models/index.js';
import { distanceM, fromGeo } from '../lib/geo.js';
import { findNearestFreeRiders } from '../riders/locationStore.js';
import { getSurge } from './surge.js';

// Can these two orders ride together? Same pickup place and drops close to each other.
function onSameRoute(a, b) {
  return (
    distanceM(fromGeo(a.pickup), fromGeo(b.pickup)) <= config.batchPickupM &&
    distanceM(fromGeo(a.drop), fromGeo(b.drop)) <= config.batchDropM
  );
}

// Returns riders to try, best first. Normally this is just "nearest first".
// Batching: if a rider close by is already collecting an order on the same route,
// that rider goes to the front of the list.
export async function pickRiders(order) {
  const point = fromGeo(order.pickup);
  const surge = await getSurge(point); // when it is busy we search in a wider circle
  const riders = await findNearestFreeRiders({
    point,
    radiusM: surge.search_radius_m,
    skipIds: order.asked_riders,
    limit: 10,
  });
  if (!riders.length) return [];

  const ids = riders.map((r) => r.rider_id);
  const theirOrders = await Order.find({
    status: 'READY', // food not collected yet
    $or: [{ rider_id: { $in: ids } }, { offer_rider_id: { $in: ids } }],
  }).lean();

  const farthest = riders[0].distance_m + config.batchExtraM;
  for (const rider of riders) {
    if (rider.distance_m > farthest) break;
    const partner = theirOrders.find(
      (o) => String(o.rider_id || o.offer_rider_id) === String(rider.rider_id) && onSameRoute(o, order),
    );
    if (partner) {
      const batched = { ...rider, batched_with: partner._id };
      return [batched, ...riders.filter((r) => r !== rider)];
    }
  }
  return riders;
}
