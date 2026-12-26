// Test hook: makes many users at once, with ready tokens. Only on when EVAL_HOOKS=true.
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Restaurant, Rider, RiderLocation, User } from '../models/index.js';
import { makeToken } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { check, point } from '../lib/validate.js';
import { randomNear, toGeo } from '../lib/geo.js';

export const evalRoutes = Router();

const count = z.number().int().min(0).max(1000).default(0);
const actorsSchema = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: point.default({ lat: 28.6139, lng: 77.209 }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

const TEST_MENU = [
  { name: 'Paneer Roll', price: 120 },
  { name: 'Veg Biryani', price: 180 },
  { name: 'Lassi', price: 60 },
];

evalRoutes.post('/actors', limit(120), async (req, res) => {
  const input = check(actorsSchema, req.body);
  const make = (n, role) =>
    Array.from({ length: n }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(),
      name: `Test ${role} ${i + 1}`,
      role,
      ...(role === 'customer' && { address: toGeo(randomNear(input.near, 2000)) }),
    }));
  const riders = make(input.riders, 'rider');
  const restaurants = make(input.restaurants, 'restaurant');
  const customers = make(input.customers, 'customer');
  const capacity = input.rider_capacity;
  const now = new Date();

  await Promise.all([
    User.insertMany([...riders, ...restaurants, ...customers]),
    Rider.insertMany(riders.map(({ _id, name }) => ({ _id, name, capacity, free_seats: capacity }))),
    Restaurant.insertMany(
      restaurants.map(({ _id, name }) => ({
        _id, name, location: toGeo(randomNear(input.near, 1000)), menu: TEST_MENU, open_menu: true,
      })),
    ),
  ]);
  // Last, so that a rider is only visible to dispatch once everything else is saved.
  // Riders start online near the point. Like all riders, they go offline after 60 s without a ping.
  await RiderLocation.insertMany(
    riders.map(({ _id }) => ({ _id, location: toGeo(randomNear(input.near, 2000)), last_ping_at: now })),
  );

  const actor = ({ _id, role }) => ({ id: String(_id), token: makeToken(_id, role) });
  res.status(201).json({
    riders: riders.map((r) => ({ ...actor(r), capacity })),
    restaurants: restaurants.map(actor),
    customers: customers.map(actor),
  });
});
