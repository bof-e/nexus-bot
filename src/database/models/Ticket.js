const mongoose = require('mongoose');

const ticketSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true },
  guildId:   { type: String, required: true },
  userId:    { type: String, required: true },
  status:    { type: String, enum: ['open', 'claimed', 'closed'], default: 'open' },
  claimedBy: { type: String, default: null },
  createdAt: { type: Number, default: () => Date.now() },
  closedAt:  { type: Number, default: null },
  category:  { type: String, default: 'Général' }
});

ticketSchema.index(
  { guildId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['open', 'claimed'] } } }
);

module.exports = mongoose.model('Ticket', ticketSchema);
