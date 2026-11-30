const mongoose = require('mongoose');

// Une ligne par jour et par guilde — reste très léger pour le tier M0.
const dailyStatsSchema = new mongoose.Schema({
  guildId:        { type: String, required: true },
  date:           { type: String, required: true }, // YYYY-MM-DD (heure de Cotonou)
  activeMembers:  { type: Number, default: 0 },     // membres ayant posté/envoyé quelque chose
  newMembers:     { type: Number, default: 0 },     // guildMemberAdd dans la journée
  voiceMinutes:   { type: Number, default: 0 },     // temps vocal total
  voicePeakHour:  { type: Number, default: -1 },    // heure de Cotonou la plus active
  aiRequests:     { type: Number, default: 0 },
  aiCostUsd:      { type: Number, default: 0 },
  sanctions:      { type: Number, default: 0 },     // warns + timeouts du jour
}, { timestamps: true });

dailyStatsSchema.index({ guildId: 1, date: -1 }, { unique: true });

module.exports = mongoose.model('DailyStats', dailyStatsSchema);
