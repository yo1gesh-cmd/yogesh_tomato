import { createServer } from 'node:http';
import { createApp } from './app.js';
import { checkConfig, config } from './config.js';
import { closeDb, connectDb } from './db.js';
import { makeAdmin } from './auth/authRoutes.js';
import { startWorker, stopWorker } from './dispatch/worker.js';
import { startLocationStore, stopLocationStore } from './riders/locationStore.js';
import { startTracker, stopTracker } from './tracking/tracker.js';

checkConfig();
await connectDb();
await makeAdmin();

startLocationStore();
startTracker();
startWorker();

const server = createServer(createApp());
server.keepAliveTimeout = 65_000; // longer than most load balancers, so they do not hit closed sockets
server.listen(config.port, () => console.log(`Tomato is running on port ${config.port}`));

// Stop cleanly: no new requests, finish the current work, save the last pings.
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 10_000).unref();
  const closed = new Promise((done) => server.close(done));
  stopTracker();
  server.closeIdleConnections();
  await closed;
  await stopWorker();
  await stopLocationStore();
  await closeDb();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
