require('dotenv').config();
const { Worker, DelayedError } = require('bullmq');
const connectDB = require('./config/db');
const { createRedisConnection } = require('./config/redis');
const { QUEUE_NAME } = require('./queue');
const Delivery = require('./models/Delivery');
const DeliveryAttempt = require('./models/DeliveryAttempt');
const Event = require('./models/Event');
const Endpoint = require('./models/Endpoint');
const { backoffDelayMs, parseRetryAfterMs, MAX_ATTEMPTS } = require('./utils/backoff');
const { createLimiter } = require('./rateLimiter');
const { publishDeliveryUpdate } = require('./utils/feed');

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RPS = 10;   // must match the default in models/Endpoint.js
const outboundLimiter = createLimiter({ limit: DEFAULT_MAX_RPS, windowMs: 1000 });

// Sends the webhook and describes what happened. Never throws.
async function sendWebhook(endpoint, event, delivery) {
  const startedAt = new Date();
  const t0 = Date.now();
  let result;

  try {
    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Hookshot/1.0',
        'X-Hookshot-Event-Id': String(event._id),
        'X-Hookshot-Delivery-Id': String(delivery._id),
      },
      body: JSON.stringify({
        id: String(event._id),
        type: event.type,
        data: event.data,
        createdAt: event.createdAt,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});

    const ok = res.status >= 200 && res.status < 300;
    result = {
      ok,
      statusCode: res.status,
      error: ok ? null : `HTTP ${res.status}`,
      retryAfterMs: res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after')) : null,
    };
  } catch (err) {
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
    result = {
      ok: false,
      statusCode: null,
      error: timedOut ? `Timed out after ${REQUEST_TIMEOUT_MS / 1000}s` : err.message,
      retryAfterMs: null,
    };
  }

  return { ...result, startedAt, durationMs: Date.now() - t0 };
}

// Saves a state change AND announces it. Publishing is not awaited: it never delays or breaks a delivery.
async function saveAndPublish(deliveryId, update) {
  const updated = await Delivery.findByIdAndUpdate(deliveryId, update, { new: true });
  if (updated) publishDeliveryUpdate(updated);
}

async function processDelivery(job, token) {
  const { deliveryId } = job.data;

  const delivery = await Delivery.findById(deliveryId);
  if (!delivery) return console.warn(`[worker] delivery ${deliveryId} not found`);
  if (delivery.status === 'succeeded' || delivery.status === 'dead') return;

  const [event, endpoint] = await Promise.all([
    Event.findById(delivery.eventId),
    Endpoint.findOne({ _id: delivery.endpointId, userId: delivery.userId }),
  ]);

  // No HTTP request is made here, so no attempt record is created
  if (!event || !endpoint || !endpoint.active) {
    await saveAndPublish(
      deliveryId,
      { $set: { status: 'dead', lastError: 'Endpoint missing or inactive, or event missing', nextRetryAt: null } }
    );
    return;
  }
    // Step 3: outbound pacing. Checked immediately before the HTTP request.
  const pacing = outboundLimiter.check(`endpoint:${endpoint._id}`, endpoint.maxRps ?? DEFAULT_MAX_RPS);
  if (!pacing.allowed) {
    // Not a failure: no attempt record, no attemptCount change, no status change.
    // The +10 ms makes sure we land just after the window resets.
    await job.moveToDelayed(Date.now() + pacing.retryAfterMs + 10, token);
    throw new DelayedError();
  }

  const result = await sendWebhook(endpoint, event, delivery);
  const attemptNumber = delivery.attemptCount + 1;

  // 1. History: one new record per real HTTP attempt (never updated afterwards)
  await DeliveryAttempt.create({
    deliveryId: delivery._id,
    userId: delivery.userId,
    eventId: delivery.eventId,
    endpointId: delivery.endpointId,
    attemptNumber,
    startedAt: result.startedAt,
    durationMs: result.durationMs,
    statusCode: result.statusCode,
    error: result.error,
    success: result.ok,
  });

  const common = {
    lastStatusCode: result.statusCode,
    lastError: result.error,
    lastAttemptAt: result.startedAt,
  };

  // 2a. Success
  if (result.ok) {
    await saveAndPublish(
      deliveryId,
      { $inc: { attemptCount: 1 }, $set: { ...common, status: 'succeeded', succeededAt: new Date(), nextRetryAt: null } }
    );
    return;
  }

  // 2b. Out of attempts -> dead
  if (attemptNumber >= MAX_ATTEMPTS) {
    await saveAndPublish(
      deliveryId,
      { $inc: { attemptCount: 1 }, $set: { ...common, status: 'dead', nextRetryAt: null } }
    );
    return;
  }

  // 2c. Schedule the next attempt
  const delay = result.retryAfterMs ?? backoffDelayMs(attemptNumber);
  const nextRetryAt = new Date(Date.now() + delay);
  await saveAndPublish(
    deliveryId,
    { $inc: { attemptCount: 1 }, $set: { ...common, status: 'retrying', nextRetryAt } }
  );
  await job.moveToDelayed(nextRetryAt.getTime(), token);
  throw new DelayedError();   // tells BullMQ "rescheduled on purpose", not "crashed"
}

(async () => {
  await connectDB();

  const worker = new Worker(QUEUE_NAME, processDelivery, {
    connection: createRedisConnection({ forWorker: true }),
    concurrency: 5,
  });

  worker.on('ready', () => console.log('[worker] ready, waiting for jobs'));
  worker.on('failed', (job, err) => console.error(`[worker] job ${job?.id} crashed:`, err.message));
  worker.on('error', (err) => console.error('[worker] error:', err.message));

  const shutdown = async () => { await worker.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})();