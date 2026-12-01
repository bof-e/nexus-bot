const mongoose = require('mongoose');

// XP de clan gagnée par jour (course serrée, bulletin campagne) — TTL 45 jours
const clanDailyXPSchema = new mongoose.Schema({
  clanId: { type: String, required: true },
  day:    { type: String, required: true }, // 'YYYY-MM-DD' (Cotonou)
  xp:     { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});

clanDailyXPSchema.index({ clanId: 1, day: 1 }, { unique: true });
clanDailyXPSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('ClanDailyXP', clanDailyXPSchema);
