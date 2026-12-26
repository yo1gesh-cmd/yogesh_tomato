import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;

// GeoJSON point: { type: 'Point', coordinates: [lng, lat] }
const geoPoint = new Schema(
  { type: { type: String, enum: ['Point'], required: true }, coordinates: { type: [Number], required: true } },
  { _id: false },
);

// Collections and indexes are created in connectDb, so mongoose must not do it by itself.
const options = { versionKey: false, autoIndex: false, autoCreate: false };

// One login per person. A rider or restaurant has the same id here and in its own collection.
const userSchema = new Schema(
  {
    email: String,
    password_hash: String,
    name: { type: String, required: true },
    role: { type: String, enum: ['customer', 'restaurant', 'rider', 'admin'], required: true },
    address: geoPoint, // a customer's saved drop point
    created_at: { type: Date, default: Date.now },
  },
  options,
);
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });

const restaurantSchema = new Schema(
  {
    name: { type: String, required: true },
    location: { type: geoPoint, required: true },
    prep_minutes: { type: Number, default: 15 },
    menu: [{ name: String, price: Number }],
    // True only for test restaurants: they also sell items that are not on the menu.
    open_menu: { type: Boolean, default: false },
  },
  options,
);

// free_seats goes down when an order is offered and up when the order ends.
// It is only taken with "free_seats > 0", so a rider can never go over capacity.
const riderSchema = new Schema(
  {
    name: { type: String, required: true },
    capacity: { type: Number, required: true },
    free_seats: { type: Number, required: true },
  },
  options,
);

// Kept apart from riders because it changes every 5 seconds.
// One small document per rider, overwritten on each ping.
const riderLocationSchema = new Schema(
  { _id: ObjectId, location: { type: geoPoint, required: true }, last_ping_at: { type: Date, required: true } },
  options,
);
riderLocationSchema.index({ location: '2dsphere' });

const orderSchema = new Schema(
  {
    customer_id: { type: ObjectId, required: true },
    restaurant_id: { type: ObjectId, required: true },
    rider_id: { type: ObjectId, default: null },
    status: { type: String, required: true, default: 'PLACED' },
    items: [{ _id: false, name: String, price: Number, quantity: Number }],
    total: { type: Number, required: true },
    pickup: { type: geoPoint, required: true },
    drop: { type: geoPoint, required: true },
    prep_minutes: { type: Number, required: true },

    // Same customer + same key = same order.
    idempotency_key: { type: String, required: true },
    request_hash: { type: String, required: true },

    payment_status: { type: String, default: 'PENDING' }, // PENDING, FAILED, PAID, REFUND_DUE
    paid_at: Date,

    // The offer that is open right now. Both are null when nobody is being asked.
    offer_id: { type: ObjectId, default: null },
    offer_rider_id: { type: ObjectId, default: null },
    asked_riders: { type: [ObjectId], default: [] }, // riders who missed or refused in this round
    missed_offers: { type: Number, default: 0 },
    assigned_at: Date,
    batched_with: { type: ObjectId, default: null },

    history: [{ _id: false, status: String, at: Date, by: String }],
    promised_at: Date,
    created_at: { type: Date, default: Date.now },
  },
  options,
);
orderSchema.index({ customer_id: 1, idempotency_key: 1 }, { unique: true });
orderSchema.index({ customer_id: 1, created_at: -1 });
orderSchema.index({ restaurant_id: 1, created_at: -1 });
orderSchema.index({ rider_id: 1, status: 1 });
orderSchema.index({ status: 1, rider_id: 1 });
orderSchema.index({ created_at: -1 });

const offerSchema = new Schema(
  {
    order_id: { type: ObjectId, required: true },
    rider_id: { type: ObjectId, required: true },
    status: { type: String, required: true }, // PENDING, ACCEPTED, EXPIRED, REJECTED, CANCELLED
    distance_m: Number,
    batched_with: { type: ObjectId, default: null },
    created_at: { type: Date, required: true },
    expires_at: { type: Date, required: true },
  },
  options,
);
offerSchema.index({ rider_id: 1, status: 1 });
offerSchema.index({ status: 1, expires_at: 1 });
// A second lock inside the database: one open offer and one accepted offer per order.
offerSchema.index({ order_id: 1 }, { name: 'one_open_offer', unique: true, partialFilterExpression: { status: 'PENDING' } });
offerSchema.index({ order_id: 1 }, { name: 'one_winner', unique: true, partialFilterExpression: { status: 'ACCEPTED' } });

// The dispatch queue. One job per order (the job id is the order id).
const jobSchema = new Schema(
  {
    _id: ObjectId,
    run_at: { type: Date, required: true },
    locked_by: { type: String, default: null },
    tries: { type: Number, default: 0 },
  },
  options,
);
jobSchema.index({ run_at: 1 });

// Payment events we have already handled. The event id is the document id.
const paymentEventSchema = new Schema(
  {
    _id: String,
    type: String,
    order_id: ObjectId,
    amount: Number,
    received_at: { type: Date, default: Date.now },
  },
  options,
);

export const User = mongoose.model('User', userSchema);
export const Restaurant = mongoose.model('Restaurant', restaurantSchema);
export const Rider = mongoose.model('Rider', riderSchema);
export const RiderLocation = mongoose.model('RiderLocation', riderLocationSchema, 'rider_locations');
export const Order = mongoose.model('Order', orderSchema);
export const Offer = mongoose.model('Offer', offerSchema);
export const Job = mongoose.model('Job', jobSchema);
export const PaymentEvent = mongoose.model('PaymentEvent', paymentEventSchema, 'payment_events');
