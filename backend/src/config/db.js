const mongoose = require('mongoose');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://mongo:27017/collab_kanban';

mongoose.set('strictQuery', true);

let listenersAttached = false;

function attachConnectionListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  const conn = mongoose.connection;
  conn.on('connected', () => {
    console.log(`[mongo] connected to ${conn.host}:${conn.port}/${conn.name}`);
  });
  conn.on('disconnected', () => {
    console.warn('[mongo] disconnected');
  });
  conn.on('reconnected', () => {
    console.log('[mongo] reconnected');
  });
  conn.on('error', (err) => {
    console.error(`[mongo] connection error: ${err.message}`);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Connect to MongoDB with bounded retries. Docker healthchecks normally guarantee
 * Mongo is up before the backend starts, but retries make local runs and restarts robust.
 */
async function connectDB({ retries = 10, delayMs = 3000 } = {}) {
  attachConnectionListeners();

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await mongoose.connect(MONGO_URI, {
        maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE || 50),
        minPoolSize: 5,
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
        autoIndex: process.env.MONGO_AUTO_INDEX !== 'false',
      });
      return mongoose.connection;
    } catch (err) {
      lastError = err;
      console.error(`[mongo] connection attempt ${attempt}/${retries} failed: ${err.message}`);
      if (attempt < retries) {
        await sleep(delayMs);
      }
    }
  }

  throw new Error(`Unable to connect to MongoDB after ${retries} attempts: ${lastError.message}`);
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('[mongo] connection closed');
  }
}

function isDBHealthy() {
  return mongoose.connection.readyState === 1;
}

module.exports = { connectDB, disconnectDB, isDBHealthy, MONGO_URI };
