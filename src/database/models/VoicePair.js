const mongoose = require('mongoose');

const voicePairSchema = new mongoose.Schema({
  guildId:         { type: String, required: true },
  userA:           { type: String, required: true }, // ids triés : userA < userB
  userB:           { type: String, required: true },
  secondsTogether: { type: Number, default: 0 },
  lastTogetherAt:  { type: Date },
});

voicePairSchema.index({ guildId: 1, userA: 1, userB: 1 }, { unique: true });
voicePairSchema.index({ guildId: 1, userA: 1, secondsTogether: -1 });
voicePairSchema.index({ guildId: 1, userB: 1, secondsTogether: -1 });

module.exports = mongoose.model('VoicePair', voicePairSchema);
