const mongoose = require('mongoose');

const pendingActionSchema = new mongoose.Schema({
  actionId:    { type: String, required: true, unique: true },
  requesterId: { type: String, required: true },
  entries:     [{ toolName: String, args: mongoose.Schema.Types.Mixed }],
  expiresAt:   { type: Date, required: true },
});

pendingActionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('PendingAction', pendingActionSchema);
