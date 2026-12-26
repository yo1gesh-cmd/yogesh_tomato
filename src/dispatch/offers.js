// The heart of dispatch: making, accepting and closing offers.
//
// Two rules must never break:
//   1. One order never has two riders.
//   2. One rider never has more orders than their capacity.
//
// Each function changes the offer, the order and the rider's free seats in ONE transaction,
// and each write says what it expects to find ("still PENDING", "no rider yet", "a seat is free").
// If two requests race, one finds what it expects and wins. The other finds nothing and stops.
import mongoose from 'mongoose';
import { config } from '../config.js';
import { Offer, Order, Rider } from '../models/index.js';
import { inTransaction } from '../db.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { checkId } from '../lib/validate.js';
import { orderChanged } from '../tracking/tracker.js';
import { addJob, wakeWorker } from './queue.js';

class Stop extends Error {} // cancels the transaction

// Ask one rider. Returns 'OFFERED', 'RIDER_FULL' or 'ORDER_TAKEN'.
export async function makeOffer(orderId, rider) {
  try {
    await inTransaction(async (session) => {
      const now = Date.now();
      const offerId = new mongoose.Types.ObjectId();

      const order = await Order.updateOne(
        { _id: orderId, status: 'READY', rider_id: null, offer_id: null },
        { $set: { offer_id: offerId, offer_rider_id: rider.rider_id } },
        { session },
      );
      if (!order.modifiedCount) throw new Stop('ORDER_TAKEN');

      // The seat is taken now, not when the rider accepts. So accepting can never go over capacity.
      const seat = await Rider.updateOne(
        { _id: rider.rider_id, free_seats: { $gt: 0 } },
        { $inc: { free_seats: -1 } },
        { session },
      );
      if (!seat.modifiedCount) throw new Stop('RIDER_FULL');

      await Offer.create(
        [{
          _id: offerId,
          order_id: orderId,
          rider_id: rider.rider_id,
          status: 'PENDING',
          distance_m: rider.distance_m,
          batched_with: rider.batched_with ?? null,
          created_at: new Date(now),
          expires_at: new Date(now + config.offerMs),
        }],
        { session },
      );
    });
    return 'OFFERED';
  } catch (err) {
    if (err instanceof Stop) return err.message;
    throw err;
  }
}

async function getOwnOffer(riderId, offerId) {
  const offer = await Offer.findById(checkId(offerId, 'Offer')).lean();
  if (!offer) throw notFound('Offer');
  if (String(offer.rider_id) !== riderId) throw forbidden('This offer is for another rider');
  return offer;
}

export async function acceptOffer(riderId, offerId) {
  const { order_id: orderId } = await getOwnOffer(riderId, offerId);
  try {
    const order = await inTransaction(async (session) => {
      const offer = await Offer.findOneAndUpdate(
        { _id: offerId, rider_id: riderId, status: 'PENDING', expires_at: { $gt: new Date() } },
        { $set: { status: 'ACCEPTED' } },
        { session },
      ).lean();
      if (!offer) throw new Stop();

      const saved = await Order.findOneAndUpdate(
        { _id: offer.order_id, status: 'READY', rider_id: null, offer_id: offer._id },
        {
          $set: {
            rider_id: offer.rider_id,
            assigned_at: new Date(),
            batched_with: offer.batched_with,
            offer_id: null,
            offer_rider_id: null,
          },
        },
        { session, returnDocument: 'after' },
      ).lean();
      if (!saved) throw new Stop();
      return saved;
    });
    orderChanged(orderId);
    return order;
  } catch (err) {
    if (!(err instanceof Stop)) throw err;
    return explainLostOffer(offerId);
  }
}

// The accept did not work. Tell the rider why.
async function explainLostOffer(offerId) {
  const offer = await Offer.findById(offerId).lean();
  // The rider tapped twice, or the app sent it again. They already have this order.
  if (offer.status === 'ACCEPTED') return Order.findById(offer.order_id).lean();
  if (offer.status === 'EXPIRED' || offer.status === 'PENDING') {
    throw conflict('OFFER_EXPIRED', 'Too late. This offer has timed out and moved to the next rider');
  }
  throw conflict('OFFER_CLOSED', 'This offer is no longer open');
}

// Close an open offer, give the seat back, and put the order in the queue again.
// Returns false if the offer was not open any more (for example, just accepted).
async function closeOffer(filter, newStatus) {
  const closed = await inTransaction(async (session) => {
    const offer = await Offer.findOneAndUpdate(
      { ...filter, status: 'PENDING' },
      { $set: { status: newStatus } },
      { session },
    ).lean();
    if (!offer) return false;

    await Order.updateOne(
      { _id: offer.order_id, offer_id: offer._id },
      {
        $set: { offer_id: null, offer_rider_id: null },
        $addToSet: { asked_riders: offer.rider_id }, // do not ask the same rider again in this round
        $inc: { missed_offers: 1 },
      },
      { session },
    );
    await Rider.updateOne({ _id: offer.rider_id }, { $inc: { free_seats: 1 } }, { session });
    await addJob(offer.order_id, session);
    return true;
  });
  if (closed) wakeWorker();
  return closed;
}

export async function rejectOffer(riderId, offerId) {
  await getOwnOffer(riderId, offerId);
  if (!(await closeOffer({ _id: offerId }, 'REJECTED'))) {
    throw conflict('OFFER_CLOSED', 'This offer is no longer open');
  }
}

// Close every offer that has run out of time.
export async function expireOldOffers() {
  const late = await Offer.find({ status: 'PENDING', expires_at: { $lte: new Date() } }, { _id: 1 })
    .sort({ expires_at: 1 })
    .limit(200)
    .lean();
  for (let i = 0; i < late.length; i += 10) {
    await Promise.all(late.slice(i, i + 10).map((o) => closeOffer({ _id: o._id }, 'EXPIRED')));
  }
}
