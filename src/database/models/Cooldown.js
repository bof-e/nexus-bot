const mongoose = require('mongoose');

const cooldownSchema = new mongoose.Schema({
  key:       { type: String, required: true, unique: true },
  lastAt:    { type: Number, required: true },
  expiresAt: { type: Date,   required: true },
});

cooldownSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('Cooldown', cooldownSchema);
