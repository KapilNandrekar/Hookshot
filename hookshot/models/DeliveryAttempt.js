const mongoose = require('mongoose');

const attemptSchema = new mongoose.Schema(
  {
    deliveryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Delivery', required: true },
    userId:     { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    eventId:    { type: mongoose.Schema.Types.ObjectId, ref: 'Event', required: true },
    endpointId: { type: mongoose.Schema.Types.ObjectId, ref: 'Endpoint', required: true },
    attemptNumber: { type: Number, required: true },
    startedAt:  { type: Date, required: true },
    durationMs: Number,
    statusCode: Number,
    error: String,
    success: { type: Boolean, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

attemptSchema.index({ deliveryId: 1, attemptNumber: 1 });

module.exports = mongoose.model('DeliveryAttempt', attemptSchema);