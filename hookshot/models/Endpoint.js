const mongoose = require('mongoose');

const endpointSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    url: {
      type: String,
      required: true,
      trim: true,//removes whitespace from both ends of the string
    },
    active: {
      type: Boolean,
      default: true,
    },
    maxRps: {
      type: Number,
      default: 10,   // documented default: 10 outbound requests per second per endpoint
      min: [1, 'maxRps must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'maxRps must be a positive integer',
      },
    },
  },
  { timestamps: true }//adds createdAt and updatedAt
);

module.exports = mongoose.model('Endpoint', endpointSchema);