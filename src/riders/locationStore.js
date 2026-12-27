// Everything about rider locations goes through this file.
// To move to another store (for example Redis GEO), only this file has to change.
//
// A ping is first kept in memory. Once a second all waiting pings are written with ONE
// bulk write. If a rider pings twice in that time, only the newest is written.
import mongoose from 'mongoose';
import { config } from '../config.js';
import { RiderLocation } from '../models/index.js';
import { fromGeo, toGeo } from '../lib/geo.js';

let waiting = new Map(); // rider id -> { point, at }
let writing = new Map(); // pings being written right now
const recent = new Map(); // the newest ping of each rider, so we often do not need the database
const RECENT_MS = 6000; // a little more than the time between two pings
let timer = null;
let currentFlush = null;

export const isOnline = (at) => Boolean(at) && Date.now() - at <= config.riderOfflineMs;

export function savePing(riderId, point) {
  const ping = { point, at: new Date() };
  waiting.set(String(riderId), ping);
  recent.set(String(riderId), ping);
}

async function writeWaiting() {
  if (!waiting.size) return;
  writing = waiting;
  waiting = new Map();
  try {
    await RiderLocation.bulkWrite(
      [...writing].map(([id, { point, at }]) => ({
        updateOne: {
          filter: { _id: new mongoose.Types.ObjectId(id) },
          update: { $set: { location: toGeo(point), last_ping_at: at } },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  } catch (err) {
    console.error('Could not save rider locations, will try again:', err.message);
    for (const [id, ping] of writing) if (!waiting.has(id)) waiting.set(id, ping);
  } finally {
    writing = new Map();
  }
}

// Only one flush runs at a time.
export function flush() {
  currentFlush ??= writeWaiting().finally(() => { currentFlush = null; });
  return currentFlush;
}

export function startLocationStore() {
  timer = setInterval(() => {
    flush();
    for (const [id, ping] of recent) if (Date.now() - ping.at > RECENT_MS) recent.delete(id);
  }, config.locationFlushMs);
}

export async function stopLocationStore() {
  clearInterval(timer);
  await flush(); // finish the one that is running
  await flush(); // then write what came in meanwhile
}

// Returns a Map: rider id -> { point, at, online }
export async function getLocations(riderIds) {
  const found = new Map();
  if (!riderIds.length) return found;
  const unknown = [];
  for (const id of riderIds.map(String)) {
    const ping = recent.get(id);
    if (ping && Date.now() - ping.at < RECENT_MS) found.set(id, ping);
    else unknown.push(id);
  }
  if (unknown.length) {
    const docs = await RiderLocation.find({ _id: { $in: unknown } }).lean();
    for (const d of docs) found.set(String(d._id), { point: fromGeo(d.location), at: d.last_ping_at });
  }
  for (const [id, loc] of found) found.set(id, { ...loc, online: isOnline(loc.at) });
  return found;
}

// Nearest riders first. Only riders who are online and have a free seat.
// Riders silent for 60 seconds drop out by themselves, because of the last_ping_at check.
// A rider who has missed a few pings may already be gone, and an offer to them wastes 30 seconds.
// So we first look for riders heard from in the last 15 seconds, and only then for the others.
export async function findNearestFreeRiders(search) {
  await flush(); // so that the search sees the newest pings
  const fresh = await findRiders(search, Math.min(config.riderFreshMs, config.riderOfflineMs));
  return fresh.length ? fresh : findRiders(search, config.riderOfflineMs);
}

async function findRiders({ point, radiusM, skipIds = [], limit }, maxSilenceMs) {
  const rows = await RiderLocation.aggregate([
    {
      $geoNear: {
        near: toGeo(point),
        key: 'location',
        distanceField: 'distance_m',
        maxDistance: radiusM,
        spherical: true,
        query: { last_ping_at: { $gte: new Date(Date.now() - maxSilenceMs) }, _id: { $nin: skipIds } },
      },
    },
    {
      $lookup: {
        from: 'riders',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $match: { free_seats: { $gt: 0 } } }, { $project: { _id: 1 } }],
        as: 'free',
      },
    },
    { $match: { free: { $ne: [] } } },
    { $limit: limit },
    { $project: { distance_m: 1 } },
  ]);
  return rows.map((r) => ({ rider_id: r._id, distance_m: Math.round(r.distance_m) }));
}
