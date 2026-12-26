import { Router } from 'express';
import { Offer, Rider } from '../models/index.js';
import { needLogin } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { check, checkId, point } from '../lib/validate.js';
import { forbidden, notFound } from '../lib/errors.js';
import { getLocations, savePing } from './locationStore.js';
import { acceptOffer, rejectOffer } from '../dispatch/offers.js';
import { orderView } from '../orders/orderView.js';
import { getEta } from '../tracking/eta.js';

export const riderRoutes = Router();

// A rider may only use their own /riders/:id addresses.
function onlySelf(req, res, next) {
  checkId(req.params.id, 'Rider');
  if (req.user.role !== 'rider' || req.user.id !== req.params.id.toLowerCase()) {
    throw forbidden('You can only do this as this rider');
  }
  next();
}

riderRoutes.get('/:id', needLogin, async (req, res) => {
  const id = checkId(req.params.id, 'Rider');
  if (req.user.role !== 'admin' && req.user.id !== id) throw forbidden();
  const rider = await Rider.findById(id).lean();
  if (!rider) throw notFound('Rider');
  const place = (await getLocations([id])).get(id);
  res.json({
    id,
    name: rider.name,
    capacity: rider.capacity,
    free_seats: rider.free_seats,
    online: place?.online ?? false,
    location: place?.point ?? null,
    last_ping_at: place?.at ?? null,
  });
});

// Called every 5 seconds by every rider, so it does no database work itself.
riderRoutes.post('/:id/location', needLogin, limit(600), onlySelf, (req, res) => {
  savePing(req.user.id, check(point, req.body));
  res.json({ ok: true });
});

riderRoutes.get('/:id/offers', needLogin, onlySelf, async (req, res) => {
  const offers = await Offer.find({ rider_id: req.user.id, status: 'PENDING', expires_at: { $gt: new Date() } })
    .sort({ created_at: 1 })
    .lean();
  res.json({
    offers: offers.map((o) => ({
      offer_id: String(o._id),
      order_id: String(o.order_id),
      distance_m: o.distance_m,
      batched_with: o.batched_with ? String(o.batched_with) : null,
      expires_at: o.expires_at,
    })),
  });
});

riderRoutes.post('/:id/offers/:offerId/accept', needLogin, onlySelf, async (req, res) => {
  const order = await acceptOffer(req.user.id, req.params.offerId);
  res.json({ accepted: true, offer_id: req.params.offerId, order_id: String(order._id), order: orderView(order, await getEta(order)) });
});

riderRoutes.post('/:id/offers/:offerId/reject', needLogin, onlySelf, async (req, res) => {
  await rejectOffer(req.user.id, req.params.offerId);
  res.json({ rejected: true, offer_id: req.params.offerId });
});
