const IORedis = require('ioredis');

const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const FEED_CHANNEL = 'hookshot:feed';// the Pub/Sub channel the worker publishes to

function createRedisConnection({ forWorker = false } = {}) {
  const conn = new IORedis(
    REDIS_URL,
    forWorker
      ? { maxRetriesPerRequest: null }                     
      : { enableOfflineQueue: false, maxRetriesPerRequest: 1 }
  );
  conn.on('error', (err) => console.error('[redis]', err.message));
  return conn;
}

function createSubscriberConnection() {
  const conn = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
  conn.on('error', (err) => console.error('[redis:subscriber]', err.message));
  return conn;
}
module.exports = { createRedisConnection, createSubscriberConnection, FEED_CHANNEL };