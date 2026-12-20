const { Queue } = require('bullmq');
const { createRedisConnection } = require('./config/redis');

const QUEUE_NAME = 'deliveries';

const deliveryQueue = new Queue(QUEUE_NAME, {
  connection: createRedisConnection(),
  defaultJobOptions: { removeOnComplete: 1000, removeOnFail: 1000 },
});
deliveryQueue.on('error', (err) => console.error('[queue]', err.message));

module.exports = { deliveryQueue, QUEUE_NAME };