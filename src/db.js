import mongoose from 'mongoose';
import { config } from './config.js';
import * as models from './models/index.js';

export async function connectDb() {
  await mongoose.connect(config.mongoUrl, { maxPoolSize: 50, serverSelectionTimeoutMS: 10_000 });
  // Make collections and indexes now. The unique indexes are part of our safety rules.
  await Promise.all(
    Object.values(models).map(async (model) => {
      await model.createCollection();
      await model.createIndexes();
    }),
  );
}

export const closeDb = () => mongoose.disconnect();

// Run several writes as one step: either all of them happen, or none do.
// If two transactions touch the same document, MongoDB cancels one and runs it again.
// Every query inside must be given the session.
export async function inTransaction(work) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => work(session), {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });
  } finally {
    await session.endSession();
  }
}
