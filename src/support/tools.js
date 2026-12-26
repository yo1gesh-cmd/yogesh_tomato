// The only way support can learn about an order. Both tools read real data from the database.
import { fromGeo, distanceM } from '../lib/geo.js';
import { getOrderFor } from '../orders/orderService.js';
import { getLocations } from '../riders/locationStore.js';
import { explainDelay } from '../ops/delays.js';
import { getEta } from '../tracking/eta.js';

async function getOrderStatus(user, orderId) {
  const order = await getOrderFor(user, orderId); // checks that this user may see it
  const eta = await getEta(order);
  const active = order.status === 'READY' || order.status === 'PICKED_UP';
  const rider = order.rider_id && active ? (await getLocations([order.rider_id])).get(String(order.rider_id)) : null;
  const goingTo = order.status === 'PICKED_UP' ? order.drop : order.pickup;
  return {
    order_id: String(order._id),
    status: order.status,
    payment_status: order.payment_status,
    rider_assigned: Boolean(order.rider_id),
    rider_online: rider ? rider.online : null,
    rider_distance_km: rider ? Math.round(distanceM(rider.point, fromGeo(goingTo)) / 100) / 10 : null,
    eta_minutes: eta?.minutes ?? null,
  };
}

async function getDelayReason(user, orderId) {
  const order = await getOrderFor(user, orderId);
  const eta = await getEta(order);
  const rider = order.rider_id ? (await getLocations([order.rider_id])).get(String(order.rider_id)) : null;
  const delay = explainDelay(order, eta, { riderOnline: !order.rider_id || Boolean(rider?.online) });
  return { order_id: String(order._id), status: order.status, eta_minutes: eta?.minutes ?? null, ...delay };
}

export const TOOLS = { get_order_status: getOrderStatus, get_delay_reason: getDelayReason };

// How we describe the tools to the AI model.
const describe = (name, description) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: {
      type: 'object',
      properties: { order_id: { type: 'string', description: 'The order id' } },
      required: ['order_id'],
    },
  },
});

export const TOOL_LIST = [
  describe('get_order_status', 'Get the real status, rider and ETA of the order. Use it for any question about where the order is.'),
  describe('get_delay_reason', 'Find out if the order is late, by how much, and why. Use it for any question about delays.'),
];
