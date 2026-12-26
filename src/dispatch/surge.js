import { config } from '../config.js';
import { Order } from '../models/index.js';
import { findNearestFreeRiders } from '../riders/locationStore.js';

const EARTH_M = 6378100;
const KEEP_MS = 3000;
const cache = new Map(); // map square -> { until, value }

// How busy is this area? level = waiting orders for each free rider.
// The answer is kept for 3 seconds per square (about 1 km wide), so busy times stay cheap.
export function getSurge(point) {
  const square = `${point.lat.toFixed(2)},${point.lng.toFixed(2)}`;
  const saved = cache.get(square);
  if (saved && saved.until > Date.now()) return saved.value;

  if (cache.size > 5000) cache.clear();
  const value = measure(point);
  cache.set(square, { until: Date.now() + KEEP_MS, value });
  value.catch(() => cache.delete(square));
  return value;
}

async function measure(point) {
  const [waiting, free] = await Promise.all([
    Order.countDocuments({
      status: 'READY',
      rider_id: null,
      pickup: { $geoWithin: { $centerSphere: [[point.lng, point.lat], config.searchRadiusM / EARTH_M] } },
    }),
    findNearestFreeRiders({ point, radiusM: config.searchRadiusM, limit: 200 }),
  ]);
  const level = Math.round((waiting / Math.max(1, free.length)) * 100) / 100;
  const isSurge = level >= config.surgeLevel;
  return {
    waiting_orders: waiting,
    free_riders: free.length,
    level,
    is_surge: isSurge,
    search_radius_m: isSurge ? config.surgeRadiusM : config.searchRadiusM,
  };
}
