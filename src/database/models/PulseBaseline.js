const mongoose = require('mongoose');

// Base de référence du rythme serveur : 1 doc par (guilde, jour-semaine, heure locale)
const pulseBaselineSchema = new mongoose.Schema({
  guildId:     { type: String, required: true },
  dow:         { type: Number, required: true },  // 0=dim … 6=sam (heure de Cotonou)
  hour:        { type: Number, required: true },  // 0-23
  msgEwma:     { type: Number, default: 0 },     // messages / tranche 5 min
  authorsEwma: { type: Number, default: 0 },     // auteurs distincts / tranche
  voiceEwma:   { type: Number, default: 0 },     // membres en vocal (moyenne)
  samples:     { type: Number, default: 0 },
}, { timestamps: true });

pulseBaselineSchema.index({ guildId: 1, dow: 1, hour: 1 }, { unique: true });

module.exports = mongoose.model('PulseBaseline', pulseBaselineSchema);
