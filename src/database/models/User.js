const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  discordId: { type: String, required: true, unique: true },
  username: { type: String, required: true },
  xp: { type: Number, default: 0 },
  dailyStreak: { type: Number, default: 0 },
  lastDaily: { type: Number, default: 0 },
  lastMessageXP: { type: Number, default: 0 },
  lastWork: { type: Number, default: 0 },
  lastMessageXPBefore: { type: Number, default: 0 }, // message d'avant : détecte les longs retours
  returnedAt:          { type: Number, default: 0 }, // 1er message après ≥7 j de silence
  returnedAfterDays:   { type: Number, default: 0 }, // durée du silence (jours)
  voteCount: { type: Number, default: 0 },
  notifications: { type: Boolean, default: true },
  coins:         { type: Number, default: 0 },
  warnCount:     { type: Number, default: 0 },
  duelStreak:    { type: Number, default: 0 },  // victoires consécutives en duel
  duelWins:      { type: Number, default: 0 },  // total victoires — BUG FIX: déclaration dupliquée supprimée
  mutedUntil:    { type: Number, default: 0 },
  reputation:    { type: Number, default: 0 },
  voiceTrackingOptOut: { type: Boolean, default: false },
  initiativeOptOut:   { type: Boolean, default: false }, // « ne plus me cibler » (gouverneur)
  memoryConsent:   { type: Boolean, default: false },
  memoryAsked:     { type: Boolean, default: false }, // proposition unique de consentement
  transferDay:       { type: String, default: '' },
  transferAmountDay: { type: Number, default: 0 },
  createdAt:     { type: Number, default: () => Date.now() }
});

userSchema.index({ xp: -1 });
userSchema.index({ lastMessageXP: -1 }); // détecteur comeback (requêtes 2 min)

module.exports = mongoose.model('User', userSchema);
