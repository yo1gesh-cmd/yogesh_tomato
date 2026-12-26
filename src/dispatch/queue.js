// The dispatch queue, kept in MongoDB. One job = "find a rider for this order".
// To use another queue (for example Redis), only this file has to change.
//
// A worker takes a job by moving its run_at 15 seconds ahead. If that worker crashes,
// the job simply becomes due again and another worker takes it.
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Job } from '../models/index.js';

const LOCK_MS = 15_000;
const bell = new EventEmitter();

// Give the session so the job is saved in the same transaction as the order change.
export async function addJob(orderId, session) {
  await Job.updateOne(
    { _id: orderId },
    { $set: { run_at: new Date(), locked_by: null, tries: 0 } },
    { upsert: true, session },
  );
}

// Oldest due job first. findOneAndUpdate is atomic, so two workers never get the same job.
export function takeJob() {
  return Job.findOneAndUpdate(
    { run_at: { $lte: new Date() } },
    { $set: { run_at: new Date(Date.now() + LOCK_MS), locked_by: randomUUID() }, $inc: { tries: 1 } },
    { sort: { run_at: 1 }, returnDocument: 'after' },
  ).lean();
}

// The locked_by check matters: if the job was added again while we worked, we leave it alone.
export const finishJob = (job) => Job.deleteOne({ _id: job._id, locked_by: job.locked_by });

export const retryJob = (job, delayMs) =>
  Job.updateOne(
    { _id: job._id, locked_by: job.locked_by },
    { $set: { run_at: new Date(Date.now() + delayMs), locked_by: null } },
  );

// Ring the bell so the worker looks now and does not wait for its next check.
export const wakeWorker = () => bell.emit('ring');

export async function waitForWork(maxMs) {
  await once(bell, 'ring', { signal: AbortSignal.timeout(maxMs) }).catch(() => {});
}
