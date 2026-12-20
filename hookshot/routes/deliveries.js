const express = require('express');
const mongoose = require('mongoose');
const Delivery = require('../models/Delivery');
const authMiddleware = require('../middleware/authMiddleware');
const DeliveryAttempt = require('../models/DeliveryAttempt');
const { enqueueDelivery } = require('../utils/deliveryDispatcher');

const router = express.Router();

router.get('/', authMiddleware, async (req, res) => {
  try {
    const filter = { userId: req.user.id };
    if (req.query.eventId) {
      if (!mongoose.Types.ObjectId.isValid(req.query.eventId)) {
        return res.status(400).json({ error: 'Invalid event ID format.' });
      }
      filter.eventId = req.query.eventId;
    }
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 200);
    const deliveries = await Delivery.find(filter).sort({ createdAt: -1 }).limit(limit);
    res.json(deliveries);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching deliveries.' });
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid delivery ID format.' });
    }
    const delivery = await Delivery.findOne({ _id: req.params.id, userId: req.user.id });
    if (!delivery) return res.status(404).json({ error: 'Delivery not found.' });
    res.json(delivery);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching delivery.' });
  }
});

router.get('/:id/attempts', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid delivery ID format.' });
    }
    const delivery = await Delivery.findOne({ _id: req.params.id, userId: req.user.id });
    if (!delivery) return res.status(404).json({ error: 'Delivery not found.' });

    const attempts = await DeliveryAttempt.find({ deliveryId: delivery._id }).sort({ attemptNumber: 1 });
    res.json(attempts);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching attempts.' });
  }
});

router.post('/:id/redeliver', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: 'Invalid delivery ID format.' });
    }

    // Ownership: missing and other users' deliveries both give 404, and nothing is created
    const source = await Delivery.findOne({ _id: req.params.id, userId: req.user.id });
    if (!source) return res.status(404).json({ error: 'Delivery not found.' });

    const key = (req.headers['idempotency-key'] || '').trim();
    if (!key) {
      return res.status(400).json({ error: 'Idempotency-Key header is required.' });
    }

    // Repeated click: this key already created a generation
    const existing = await Delivery.findOne({ userId: req.user.id, redeliverKey: key });
    if (existing) {
      if (String(existing.redeliveryOf) !== String(source._id)) {
        return res.status(422).json({ error: 'This Idempotency-Key was already used for a different delivery.' });
      }
      return res.status(200).json(existing);
    }

    // Create the next generation (retry a few times if two requests pick the same sequence)
    let created = null;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const last = await Delivery.findOne({ eventId: source.eventId, endpointId: source.endpointId })
        .sort({ sequence: -1 });
      try {
        created = await Delivery.create({
          userId: source.userId,
          eventId: source.eventId,
          endpointId: source.endpointId,
          sequence: (last?.sequence ?? 0) + 1,
          redeliveryOf: source._id,
          redeliverKey: key,
        });
      } catch (err) {
        if (err.code !== 11000) throw err;
        // Duplicate key: either the same Idempotency-Key just won a race, or the sequence was taken
        const dup = await Delivery.findOne({ userId: req.user.id, redeliverKey: key });
        if (dup) return res.status(200).json(dup);
      }
    }
    if (!created) {
      return res.status(409).json({ error: 'Could not create the redelivery, please try again.' });
    }

    await enqueueDelivery(created);   // never throws; a queue failure is recorded as enqueueError
    return res.status(201).json(created);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error creating redelivery.' });
  }
});

module.exports = router;