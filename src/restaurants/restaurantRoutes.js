import { Router } from 'express';
import { z } from 'zod';
import { Restaurant } from '../models/index.js';
import { needLogin, needRole } from '../lib/auth.js';
import { check, checkId } from '../lib/validate.js';
import { fromGeo } from '../lib/geo.js';
import { notFound } from '../lib/errors.js';

export const restaurantRoutes = Router();

const view = (r) => ({
  id: String(r._id),
  name: r.name,
  location: fromGeo(r.location),
  prep_minutes: r.prep_minutes,
  menu: r.menu.map((m) => ({ id: String(m._id), name: m.name, price: m.price })),
});

const price = z.number().min(0).max(100_000);
const menuSchema = z.object({
  items: z.array(z.object({ name: z.string().trim().min(1).max(100), price })).min(1).max(200),
  prep_minutes: z.number().int().min(1).max(120).optional(),
});

restaurantRoutes.get('/', async (req, res) => {
  const list = await Restaurant.find({ open_menu: false }).limit(100).lean();
  res.json({ restaurants: list.map(view) });
});

restaurantRoutes.get('/:id', async (req, res) => {
  const restaurant = await Restaurant.findById(checkId(req.params.id, 'Restaurant')).lean();
  if (!restaurant) throw notFound('Restaurant');
  res.json(view(restaurant));
});

// Replace your own menu.
restaurantRoutes.put('/me/menu', needLogin, needRole('restaurant'), async (req, res) => {
  const { items, prep_minutes } = check(menuSchema, req.body);
  const restaurant = await Restaurant.findByIdAndUpdate(
    req.user.id,
    { $set: { menu: items, ...(prep_minutes && { prep_minutes }) } },
    { returnDocument: 'after' },
  ).lean();
  if (!restaurant) throw notFound('Restaurant');
  res.json(view(restaurant));
});
