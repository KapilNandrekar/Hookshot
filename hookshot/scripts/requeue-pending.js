require('dotenv').config();
const connectDB = require('../config/db');
const Delivery = require('../models/Delivery');
const { deliveryQueue } = require('../queue');

(async () => {
  await connectDB();
  await deliveryQueue.waitUntilReady();

  const pending = await Delivery.find({ status: { $in: ['pending', 'retrying'] } });
  let requeued = 0;
  for (const d of pending) {
    if (await deliveryQueue.getJob(String(d._id))) continue;   // already queued
    const delay = d.nextRetryAt ? Math.max(0, d.nextRetryAt.getTime() - Date.now()) : 0;
    await deliveryQueue.add('deliver', { deliveryId: String(d._id) }, { jobId: String(d._id), delay });
    await Delivery.updateOne({ _id: d._id }, { $unset: { enqueueError: 1 } });
    requeued++;
  }
  console.log(`Checked ${pending.length} pending deliveries, re-queued ${requeued}.`);
  process.exit(0);
})();