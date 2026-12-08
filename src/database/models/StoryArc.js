const mongoose = require('mongoose');

/**
 * Arc narratif multi-jours (phase 5) : un « boss » qui revient plus fort
 * chaque jour, nommé d'après un fait de lore. Le Gouverneur publie un
 * chapitre par jour via le détecteur storyArc / l'action storyBeat.
 */
const storyArcSchema = new mongoose.Schema({
  guildId:    { type: String, required: true },
  name:       { type: String, required: true },   // nom du boss
  epithet:    { type: String, default: '' },      // « celle qui a… »
  loreSource: { type: String, default: '' },      // clé de dédup lore utilisée
  day:        { type: Number, default: 0 },       // chapitres publiés
  totalDays:  { type: Number, default: 5 },
  status:     { type: String, enum: ['active', 'done'], default: 'active' },
  channelId:  { type: String, default: null },
  startedAt:  { type: Date, default: Date.now },
  lastBeatAt: { type: Date, default: Date.now },
  doneAt:     { type: Date, default: null },
}, { timestamps: true });

storyArcSchema.index({ guildId: 1, status: 1 });
storyArcSchema.index({ guildId: 1, createdAt: -1 });

module.exports = mongoose.model('StoryArc', storyArcSchema);
