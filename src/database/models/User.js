const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  discordId: { type: String, required: true, unique: true },
  username: { type: String, required: true },
  xp: { type: Number, default: 0 },
  dailyStreak: { type: Number, default: 0 },
  lastDaily: { type: Number, default: 0 },
  lastMessageXP: { type: Number, default: 0 },
  voteCount: { type: Number, default: 0 },
  notifications: { type: Boolean, default: true },
  coins:         { type: Number, default: 0 },
  warnCount:     { type: Number, default: 0 },
  duelStreak:    { type: Number, default: 0 },  // victoires consécutives en duel
  duelWins:      { type: Number, default: 0 },  // total victoires — BUG FIX: déclaration dupliquée supprimée
  mutedUntil:    { type: Number, default: 0 },
  reputation:    { type: Number, default: 0 },
  voiceTrackingOptOut: { type: Boolean, default: false },
  memoryConsent:   { type: Boolean, default: false },
  memoryAsked:     { type: Boolean, default: false }, // proposition unique de consentement
  createdAt:     { type: Number, default: () => Date.now() }
});

userSchema.index({ xp: -1 });

module.exports = mongoose.model('User', userSchema);
