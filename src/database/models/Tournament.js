const mongoose = require('mongoose');

// Tournoi auto-organisé : inscriptions par bouton, tableau généré,
// résultats déclarés par l'organisateur (ou vision plus tard).
const tournamentSchema = new mongoose.Schema({
  guildId:      { type: String, required: true },
  channelId:    { type: String, required: true },
  messageId:    { type: String, default: null },
  organizerId:  { type: String, required: true },
  game:         { type: String, required: true },
  format:       { type: String, enum: ['simple', 'double'], default: 'simple' },
  teamSize:     { type: Number, default: 1, min: 1, max: 5 },
  maxPlayers:   { type: Number, default: 16 },
  startsAt:     { type: Date, required: true },
  status:       { type: String, enum: ['inscriptions', 'en_cours', 'termine'], default: 'inscriptions' },
  players:      { type: [String], default: [] }, // discordIds
  bracket:      { type: mongoose.Schema.Types.Mixed, default: null }, // généré au lancement
  winnerId:     { type: String, default: null },
  rewardedAt:   { type: Date, default: null },
}, { timestamps: true });

tournamentSchema.index({ guildId: 1, status: 1 });
tournamentSchema.index({ status: 1, startsAt: 1 });

module.exports = mongoose.model('Tournament', tournamentSchema);
