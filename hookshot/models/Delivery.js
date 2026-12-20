const mongoose = require('mongoose');

const deliverySchema = new mongoose.Schema(
  {
    userId:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    eventId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
    endpointId: { type: mongoose.Schema.Types.ObjectId, ref: 'Endpoint', required: true },
    status: {
      type: String,
      enum: ['pending', 'succeeded', 'retrying', 'dead'],
      default: 'pending',
    },
    attemptCount: { type: Number, default: 0 },
    sequence:     { type: Number, default: 1 },   // used later by manual redelivery (Step 4)
    lastStatusCode: Number,
    lastError: String,
    lastAttemptAt: Date,
    nextRetryAt: Date,
    succeededAt: Date,
    enqueueError: String,
    redeliveryOf: { type: mongoose.Schema.Types.ObjectId, ref: 'Delivery' },  // set on redelivered generations
    redeliverKey: String,                                                     // the Idempotency-Key that created it                         // set if the queue insert failed
  },
  { timestamps: true }
);

deliverySchema.index({ eventId: 1, endpointId: 1, sequence: 1 }, { unique: true });
deliverySchema.index({ userId: 1, createdAt: -1 });
// One redelivery per (user, Idempotency-Key). Only deliveries that have a key are indexed.
deliverySchema.index(
  { userId: 1, redeliverKey: 1 },
  { unique: true, partialFilterExpression: { redeliverKey: { $type: 'string' } } }
);
module.exports = mongoose.model('Delivery', deliverySchema);