const Delivery = require('../models/Delivery');
const { deliveryQueue } = require('../queue');

async function enqueueDelivery(delivery) {
  try {
    await deliveryQueue.add(
      'deliver',
      { deliveryId: String(delivery._id) },
      { jobId: String(delivery._id) }          // stable jobId = deliveryId
    );
  } catch (err) {
    console.error(`[dispatch] enqueue failed for delivery ${delivery._id}:`, err.message);
    await Delivery.updateOne(
      { _id: delivery._id },
      { $set: { enqueueError: err.message } }
    ).catch(() => {});
  }
}

async function dispatchEvent(event) {
  let deliveries = [];
  try {
    deliveries = await Delivery.insertMany(
      event.endpointIds.map((endpointId) => ({
        userId: event.userId,
        eventId: event._id,
        endpointId,
        sequence: 1,
      }))
    );
  } catch (err) {
    console.error(`[dispatch] could not create deliveries for event ${event._id}:`, err.message);
    return;
  }
  for (const d of deliveries) {
    await enqueueDelivery(d);
  }
}

module.exports = { dispatchEvent, enqueueDelivery };