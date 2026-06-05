const mongoose = require('mongoose');

const giveawaySchema = new mongoose.Schema({
  messageId: { type: String, required: true, unique: true },
  channelId: { type: String, required: true },
  guildId:   { type: String, required: true },
  prize:     { type: String, required: true },
  winnerCount: { type: Number, default: 1 },
  endsAt:    { type: Number, required: true },
  winners:   [{ type: String }],
  participants: [{ type: String }],
  ended:     { type: Boolean, default: false }
});

module.exports = mongoose.model('Giveaway', giveawaySchema);
