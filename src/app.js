import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import swaggerUi from 'swagger-ui-express';
import { config } from './config.js';
import { openapi } from './docs/openapi.js';
import { errorHandler, unknownRoute } from './lib/errors.js';
import { limit } from './lib/rateLimit.js';
import { authRoutes } from './auth/authRoutes.js';
import { evalRoutes } from './eval/evalRoutes.js';
import { opsRoutes } from './ops/opsRoutes.js';
import { orderRoutes } from './orders/orderRoutes.js';
import { paymentRoutes } from './payments/paymentRoutes.js';
import { restaurantRoutes } from './restaurants/restaurantRoutes.js';
import { riderRoutes } from './riders/riderRoutes.js';
import { supportRoutes } from './support/supportRoutes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({ contentSecurityPolicy: false })); // the /docs page needs inline scripts

  app.get('/', (req, res) => res.json({ name: 'Tomato API', docs: '/docs' }));
  app.get('/health', (req, res) => {
    const ok = mongoose.connection.readyState === 1;
    res.status(ok ? 200 : 503).json({ ok });
  });
  app.get('/openapi.json', (req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

  app.use('/api', limit(30_000)); // a wide safety net per IP; tighter limits are on the routes
  app.use('/api/payments', paymentRoutes); // before express.json, because it needs the raw body
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/auth', authRoutes);
  app.use('/api/restaurants', restaurantRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/support', supportRoutes);
  app.use('/api/ops', opsRoutes);
  if (config.evalHooks) app.use('/api/eval', evalRoutes);

  app.use(unknownRoute);
  app.use(errorHandler);
  return app;
}
