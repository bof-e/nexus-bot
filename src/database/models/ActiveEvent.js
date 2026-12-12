const mongoose = require('mongoose');

/**
 * Session d'événement aléatoire active (pluie de coins, quiz flash, boss raid, coffre).
 * Persistée pour que les collecteurs puissent être rattachés après un redémarrage.
 */
const activeEventSchema = new mongoose.Schema({
  eventId:   { type: String, required: true },   // pluie_de_coins | quiz_flash | boss_raid | coffre_mystere
  guildId:   { type: String },
  channelId: { type: String, required: true },
  messageId: { type: String, required: true },
  state:     { type: mongoose.Schema.Types.Mixed, default: {} },
  endsAt:    { type: Date, required: true },
}, { timestamps: true });

activeEventSchema.index({ messageId: 1 }, { unique: true });
activeEventSchema.index({ endsAt: 1 });
activeEventSchema.index({ eventId: 1, endsAt: 1 });

module.exports = mongoose.model('ActiveEvent', activeEventSchema);
