// The dispatch worker. It runs beside the web server and never inside a request.
// Two loops: one takes jobs from the queue, the other closes offers that timed out.
import { config } from '../config.js';
import { Order } from '../models/index.js';
import { expireOldOffers, makeOffer } from './offers.js';
import { pickRiders } from './pickRiders.js';
import { finishJob, retryJob, takeJob, waitForWork, wakeWorker } from './queue.js';

const EXPIRE_CHECK_MS = 1000;
let running = false;
let loops = [];
const busy = new Set(); // jobs being worked on now

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Returns true when there is nothing more to do for this order right now.
export async function dispatchOrder(orderId) {
  const order = await Order.findById(orderId).lean();
  if (!order || order.status !== 'READY' || order.rider_id || order.offer_id) return true;

  for (const rider of await pickRiders(order)) {
    const result = await makeOffer(order._id, rider);
    if (result !== 'RIDER_FULL') return true; // offered, or somebody else took care of the order
  }

  // Everybody near has been asked. Start a new round, so they can be asked again.
  if (order.asked_riders.length) await Order.updateOne({ _id: order._id }, { $set: { asked_riders: [] } });
  return false;
}

async function work(job) {
  try {
    if (await dispatchOrder(job._id)) await finishJob(job);
    else await retryJob(job, Math.min(1000 + job.tries * 250, 3000)); // no free rider yet
  } catch (err) {
    console.error(`Dispatch failed for order ${job._id}, will try again:`, err.message);
    await retryJob(job, 1000).catch(() => {}); // if this fails too, the lock runs out by itself
  }
}

async function jobLoop() {
  while (running) {
    try {
      const job = busy.size < config.workerConcurrency ? await takeJob() : null;
      if (!job) {
        await waitForWork(config.workerPollMs);
        continue;
      }
      const task = work(job).finally(() => {
        const wasFull = busy.size >= config.workerConcurrency;
        busy.delete(task);
        if (wasFull) wakeWorker(); // a place is free again, so look for the next job
      });
      busy.add(task);
    } catch (err) {
      console.error('Dispatch queue error:', err.message);
      await sleep(1000);
    }
  }
}

async function expireLoop() {
  while (running) {
    await expireOldOffers().catch((err) => console.error('Could not close old offers:', err.message));
    await sleep(EXPIRE_CHECK_MS);
  }
}

export function startWorker() {
  running = true;
  loops = [jobLoop(), expireLoop()];
}

export async function stopWorker() {
  running = false;
  wakeWorker();
  await Promise.all(loops);
  await Promise.all(busy);
}
