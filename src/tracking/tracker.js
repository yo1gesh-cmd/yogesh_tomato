// Live tracking with Server-Sent Events (SSE).
//
// All open streams share one loop. Once a second it reads the tracked orders and their riders
// with a few queries, no matter how many people are watching, and sends what is new.
// Status changes made in this process are sent at once. Changes made by another copy of the
// app are found by the loop, so this also works when several copies are running.
import { config } from '../config.js';
import { Order } from '../models/index.js';
import { getLocations } from '../riders/locationStore.js';
import { isFinished } from '../orders/orderRules.js';
import { activeOrdersOf, computeEta } from './eta.js';

const watchers = new Map(); // order id -> Set of open streams
let timer = null;
let loopIsBusy = false;

function buildUpdate(order, location, eta) {
  const rider = order.rider_id && {
    id: String(order.rider_id),
    online: location?.online ?? false,
    location: location?.point ?? null,
    last_ping_at: location?.at ?? null,
  };
  return {
    order_id: String(order._id),
    status: order.status,
    rider: rider || null,
    location: rider ? rider.location : null,
    eta_minutes: eta?.minutes ?? null,
    eta_seconds: eta?.seconds ?? null,
    eta_at: eta?.at ?? null,
    at: new Date(),
  };
}

function send(watcher, type, data) {
  watcher.res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  watcher.lastSentAt = Date.now();
}

// Compare with what this stream has already seen, and send only what is new.
function sendNews(watcher, order, update) {
  // One event for each status step, so none is skipped even if two happen quickly.
  for (const step of order.history.slice(watcher.stepsSeen)) {
    send(watcher, 'status', { ...update, status: step.status, at: step.at });
    watcher.stepsSeen += 1;
  }

  if (update.rider && watcher.riderSeen !== update.rider.id) {
    watcher.riderSeen = update.rider.id;
    send(watcher, 'rider_assigned', update);
  }

  if (isFinished(order.status)) {
    send(watcher, 'end', update);
    watcher.stop();
    return;
  }

  const pingAt = update.rider?.last_ping_at?.getTime() ?? 0;
  if (pingAt > watcher.pingSeen) {
    watcher.pingSeen = pingAt;
    send(watcher, 'location', update);
  } else if (Date.now() - watcher.lastSentAt >= config.trackEtaMs) {
    send(watcher, 'eta', update); // also keeps quiet connections open
  }
}

// Read orders and riders once, then update every stream that watches them.
async function refresh(orderIds) {
  const orders = await Order.find({ _id: { $in: orderIds } }).lean();
  const riderIds = [...new Set(orders.filter((o) => o.rider_id && !isFinished(o.status)).map((o) => String(o.rider_id)))];
  const [locations, riderOrders] = riderIds.length
    ? await Promise.all([getLocations(riderIds), activeOrdersOf(riderIds)])
    : [new Map(), []];

  for (const order of orders) {
    const location = locations.get(String(order.rider_id));
    const sameRider = riderOrders.filter((o) => String(o.rider_id) === String(order.rider_id));
    const update = buildUpdate(order, location, computeEta(order, location?.point, sameRider));
    for (const watcher of [...(watchers.get(String(order._id)) ?? [])]) sendNews(watcher, order, update);
  }
}

// Call this after changing an order.
export function orderChanged(orderId) {
  const id = String(orderId);
  if (watchers.has(id)) refresh([id]).catch((err) => console.error('Tracking error:', err.message));
}

export async function startStream(order, req, res) {
  const id = String(order._id);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tells nginx not to hold events back
  });

  const locations = order.rider_id && !isFinished(order.status) ? await getLocations([order.rider_id]) : new Map();
  const riderOrders = order.rider_id ? await activeOrdersOf([order.rider_id]) : [];
  const location = locations.get(String(order.rider_id));
  const update = buildUpdate(order, location, computeEta(order, location?.point, riderOrders));

  const watcher = {
    res,
    stepsSeen: order.history.length,
    riderSeen: update.rider?.id ?? null,
    pingSeen: update.rider?.last_ping_at?.getTime() ?? 0,
    lastSentAt: 0,
    stop() {
      const group = watchers.get(id);
      group?.delete(watcher);
      if (group?.size === 0) watchers.delete(id);
      res.end();
    },
  };

  send(watcher, 'snapshot', update); // where things are right now
  if (isFinished(order.status)) {
    send(watcher, 'end', update);
    res.end();
    return;
  }
  if (req.destroyed || res.destroyed) return; // the customer has already left

  if (!watchers.has(id)) watchers.set(id, new Set());
  watchers.get(id).add(watcher);
  res.on('close', watcher.stop);
  res.on('error', watcher.stop);
  orderChanged(id); // in case something changed while we were connecting
}

export function startTracker() {
  timer = setInterval(async () => {
    if (!watchers.size || loopIsBusy) return;
    loopIsBusy = true;
    try {
      await refresh([...watchers.keys()]);
    } catch (err) {
      console.error('Tracking error:', err.message);
    } finally {
      loopIsBusy = false;
    }
  }, config.trackPollMs);
}

export function stopTracker() {
  clearInterval(timer);
  for (const group of [...watchers.values()]) for (const watcher of [...group]) watcher.stop();
}
