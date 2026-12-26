import { fromGeo } from '../lib/geo.js';

const idOrNull = (id) => (id ? String(id) : null);

// The JSON we send for an order. "eta" comes from tracking/eta.js.
export function orderView(order, eta = null) {
  return {
    id: String(order._id),
    status: order.status,
    total: order.total,
    items: order.items,
    customer_id: String(order.customer_id),
    restaurant_id: String(order.restaurant_id),
    rider_id: idOrNull(order.rider_id),
    payment_status: order.payment_status,
    pickup: fromGeo(order.pickup),
    drop: fromGeo(order.drop),
    batched_with: idOrNull(order.batched_with),
    eta_minutes: eta ? eta.minutes : null,
    eta_at: eta ? eta.at : null,
    promised_at: order.promised_at,
    assigned_at: order.assigned_at ?? null,
    created_at: order.created_at,
    history: order.history,
  };
}
