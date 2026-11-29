const mongoose = require('mongoose');

const voiceSessionSchema = new mongoose.Schema({
  guildId:     { type: String, required: true },
  discordId:   { type: String, required: true },
  channelId:   { type: String, required: true },
  joinedAt:    { type: Number, required: true },
  leftAt:      { type: Number, required: true },
  durationSec: { type: Number, required: true },
  streamed:    { type: Boolean, default: false },
  approxStart: { type: Boolean, default: false }, // session reconstruite au démarrage
  expiresAt:   { type: Date, required: true },
});

voiceSessionSchema.index({ guildId: 1, discordId: 1, leftAt: -1 });
// TTL : purge automatique après VOICE_HISTORY_DAYS
voiceSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('VoiceSession', voiceSessionSchema);
