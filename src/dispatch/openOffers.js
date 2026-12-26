// Riders ask "any offers for me?" all the time. With 100 riders asking every second, that would
// be 100 database reads a second. So we wait a quarter of a second, collect everyone who asked,
// and read the offers for all of them with ONE query.
import { Offer } from '../models/index.js';

const COLLECT_MS = 250;
let nextRead = null; // { riderIds, result }

async function readFor(riderIds) {
  await new Promise((done) => setTimeout(done, COLLECT_MS));
  nextRead = null; // anyone who asks from now on goes into the next read
  const offers = await Offer.find({
    rider_id: { $in: [...riderIds] },
    status: 'PENDING',
    expires_at: { $gt: new Date() },
  }).sort({ created_at: 1 }).lean();
  return Map.groupBy(offers, (offer) => String(offer.rider_id));
}

export async function getOpenOffers(riderId) {
  if (!nextRead) {
    const riderIds = new Set();
    nextRead = { riderIds, result: readFor(riderIds) };
  }
  nextRead.riderIds.add(riderId);
  return (await nextRead.result).get(riderId) ?? [];
}
