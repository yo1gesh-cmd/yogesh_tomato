// Every setting lives here. Values come from environment variables.
const env = process.env;
const isOn = (value) => value === 'true' || value === '1';

export const config = {
  port: Number(env.PORT || 3000),
  mongoUrl: env.MONGO_URL || 'mongodb://127.0.0.1:27017/tomato?replicaSet=rs0&directConnection=true',
  isProduction: env.NODE_ENV === 'production',

  // How many proxies sit in front of the app (most hosting sites use 1).
  trustProxy: Number(env.TRUST_PROXY || 0),

  jwtSecret: env.JWT_SECRET || 'dev-only-secret',
  jwtLife: env.JWT_LIFE || '12h',
  adminEmail: env.ADMIN_EMAIL,
  adminPassword: env.ADMIN_PASSWORD,

  // Test hooks. Keep these off unless you need them.
  evalHooks: isOn(env.EVAL_HOOKS),
  mockPayments: isOn(env.MOCK_PAYMENTS),

  webhookSecret: env.PAYMENT_WEBHOOK_SECRET || '',
  webhookMaxAgeSeconds: 300,

  // Riders
  riderOfflineMs: Number(env.RIDER_OFFLINE_SECONDS || 60) * 1000,
  riderFreshMs: 15_000, // no ping for this long (3 missed pings): ask this rider last
  locationFlushMs: 1000,

  // Dispatch
  offerMs: Number(env.OFFER_SECONDS || 30) * 1000,
  searchRadiusM: Number(env.SEARCH_RADIUS_M || 5000),
  surgeRadiusM: Number(env.SURGE_RADIUS_M || 8000),
  surgeLevel: 2, // waiting orders per free rider
  batchPickupM: 300, // two pickups this close count as "the same place"
  batchDropM: 2000, // two drops this close count as "the same route"
  batchExtraM: 1000, // how much farther than the nearest rider a batch rider may be
  workerConcurrency: 10,
  workerPollMs: 1000,

  // Travel time guesses
  riderSpeedKmh: 20,
  roadFactor: 1.3, // roads are longer than a straight line

  // Live tracking
  trackPollMs: 1000,
  trackEtaMs: 15000,

  // AI support
  groqApiKey: env.GROQ_API_KEY || '',
  groqModel: env.GROQ_MODEL || 'openai/gpt-oss-20b',
  groqBaseUrl: env.GROQ_BASE_URL || undefined,
};

// Stop early if a live server is missing a secret.
export function checkConfig() {
  const problems = [];
  if (!config.webhookSecret) problems.push('PAYMENT_WEBHOOK_SECRET is not set');
  if (config.isProduction && !env.JWT_SECRET) problems.push('JWT_SECRET is not set');
  if (config.isProduction && !env.MONGO_URL) problems.push('MONGO_URL is not set');
  if (problems.length) throw new Error(`Bad config: ${problems.join('; ')}`);
}
