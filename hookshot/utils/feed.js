const { createRedisConnection, FEED_CHANNEL } = require('../config/redis');

// A normal (non-subscriber) fail-fast connection. A Redis hiccup must never slow or break a delivery.
const publisher = createRedisConnection();

// Announces a delivery's new state. Never throws.
async function publishDeliveryUpdate(delivery) {
  try {
    const message = {
      userId: String(delivery.userId),            // read from MongoDB by the worker, never from a browser
      delivery: {
        _id: String(delivery._id),
        eventId: String(delivery.eventId),
        endpointId: String(delivery.endpointId),
        status: delivery.status,
        attemptCount: delivery.attemptCount,
        sequence: delivery.sequence,
        lastStatusCode: delivery.lastStatusCode ?? null,
        lastError: delivery.lastError ?? null,
        lastAttemptAt: delivery.lastAttemptAt ?? null,
        nextRetryAt: delivery.nextRetryAt ?? null,
        succeededAt: delivery.succeededAt ?? null,
        updatedAt: delivery.updatedAt,
      },
    };
    await publisher.publish(FEED_CHANNEL, JSON.stringify(message));
  } catch (err) {
    console.error('[feed] publish failed:', err.message);
  }
}

module.exports = { publishDeliveryUpdate };