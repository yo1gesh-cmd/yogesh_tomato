import { Router } from 'express';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { z } from 'zod';
import { config } from '../config.js';
import { inTransaction } from '../db.js';
import { Restaurant, Rider, User } from '../models/index.js';
import { makeToken, needLogin } from '../lib/auth.js';
import { limit } from '../lib/rateLimit.js';
import { check, point } from '../lib/validate.js';
import { toGeo } from '../lib/geo.js';
import { ApiError, conflict, notFound } from '../lib/errors.js';

export const authRoutes = Router();

const email = z.string().trim().toLowerCase().pipe(z.email().max(200));
const person = {
  name: z.string().trim().min(1).max(100),
  email,
  password: z.string().min(8).max(72), // bcrypt only reads the first 72 bytes
};

// Admin is not in this list on purpose. The admin is made from env settings (see makeAdmin).
const registerSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('customer'), ...person, address: point.optional() }),
  z.object({ role: z.literal('restaurant'), ...person, location: point }),
  z.object({ role: z.literal('rider'), ...person, capacity: z.number().int().min(1).max(5).default(2) }),
]);
const loginSchema = z.object({ email, password: z.string().max(200) });

const loginReply = (user) => ({ token: makeToken(user._id, user.role), user: { id: String(user._id), name: user.name, role: user.role } });

authRoutes.post('/register', limit(30), async (req, res) => {
  const input = check(registerSchema, req.body);
  const user = {
    _id: new mongoose.Types.ObjectId(),
    name: input.name,
    email: input.email,
    role: input.role,
    password_hash: await bcrypt.hash(input.password, 10),
    ...(input.address && { address: toGeo(input.address) }),
  };
  try {
    await inTransaction(async (session) => {
      await User.create([user], { session });
      if (input.role === 'restaurant') {
        await Restaurant.create([{ _id: user._id, name: user.name, location: toGeo(input.location), menu: [] }], { session });
      }
      if (input.role === 'rider') {
        await Rider.create([{ _id: user._id, name: user.name, capacity: input.capacity, free_seats: input.capacity }], { session });
      }
    });
  } catch (err) {
    if (err.code === 11000) throw conflict('EMAIL_TAKEN', 'This email is already registered');
    throw err;
  }
  res.status(201).json(loginReply(user));
});

// Compared against when the email is unknown, so both cases take the same time.
const FAKE_HASH = bcrypt.hashSync('nobody-has-this-password', 10);

authRoutes.post('/login', limit(30), async (req, res) => {
  const input = check(loginSchema, req.body);
  const user = await User.findOne({ email: input.email }).lean();
  const ok = await bcrypt.compare(input.password, user?.password_hash || FAKE_HASH);
  if (!user || !ok) throw new ApiError(401, 'WRONG_LOGIN', 'Wrong email or password');
  res.json(loginReply(user));
});

authRoutes.get('/me', needLogin, async (req, res) => {
  const user = await User.findById(req.user.id).lean();
  if (!user) throw notFound('User');
  res.json({ id: String(user._id), name: user.name, role: user.role, email: user.email ?? null });
});

// Make the admin on start, if ADMIN_EMAIL and ADMIN_PASSWORD are set and it is not there yet.
export async function makeAdmin() {
  if (!config.adminEmail || !config.adminPassword) return;
  await User.updateOne(
    { email: config.adminEmail.trim().toLowerCase() },
    { $setOnInsert: { name: 'Admin', role: 'admin', password_hash: await bcrypt.hash(config.adminPassword, 10) } },
    { upsert: true },
  );
}
