const mongoose = require('mongoose');

// Journal des décisions du Gouverneur d'initiatives : envoyées, planifiées,
// ombre, silences et quasi-occasions. TTL 60 jours.
const initiativeLogSchema = new mongoose.Schema({
  guildId:        { type: String, required: true },
  type:           { type: String, required: true },
  family:         { type: String, default: '' },
  dedupeKey:      { type: String, required: true }, // unique — verrou anti-double-déclenchement
  status:         { type: String, enum: ['considered', 'shadow', 'scheduled', 'sent', 'skipped', 'failed'], default: 'considered' },
  score:          { type: Number, default: 0 },
  scoreParts:     { type: mongoose.Schema.Types.Mixed, default: {} },
  silenceReason:  { type: String, default: '' },
  facts:          { type: mongoose.Schema.Types.Mixed, default: {} },
  action:         { type: String, default: '' },
  channelId:      { type: String, default: null },
  messageId:      { type: String, default: null },
  scheduledFor:   { type: Number, default: 0 },
  sentAt:         { type: Number, default: 0 },
  outcome:        { type: mongoose.Schema.Types.Mixed, default: null }, // { reactions, replies, participants, score, measuredAt }
  llm:            { type: mongoose.Schema.Types.Mixed, default: { used: false } },
  treasury:       { type: mongoose.Schema.Types.Mixed, default: { coins: 0, xp: 0 } },
  namedUsers:     { type: [String], default: [] }, // membres cités (plafonds nominatifs)
  expiresAt:      { type: Date }, // TTL 60 jours (index expireAfterSeconds)
}, { timestamps: true });

initiativeLogSchema.index({ dedupeKey: 1 }, { unique: true });
initiativeLogSchema.index({ guildId: 1, status: 1, sentAt: -1 });
initiativeLogSchema.index({ status: 1, scheduledFor: 1 });
initiativeLogSchema.index({ status: 1, sentAt: 1 }); // mesure des outcomes
initiativeLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('InitiativeLog', initiativeLogSchema);
