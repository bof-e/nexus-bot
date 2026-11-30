const mongoose = require('mongoose');

// Campagne de clans hebdomadaire : objectifs bornés, bulletin du soir,
// bonus XP de clan le dimanche pour le clan vainqueur.
const clanCampaignSchema = new mongoose.Schema({
  guildId:    { type: String, required: true },
  weekStart:  { type: String, required: true }, // YYYY-MM-DD du lundi
  objectives: { type: mongoose.Schema.Types.Mixed, default: [] }, // [{type, target, clanId?, label}]
  progress:   { type: mongoose.Schema.Types.Mixed, default: {} },  // clanId -> score
  status:     { type: String, enum: ['active', 'termine'], default: 'active' },
  winnerId:   { type: String, default: null }, // clanId gagnant
}, { timestamps: true });

clanCampaignSchema.index({ guildId: 1, weekStart: 1 }, { unique: true });
clanCampaignSchema.index({ status: 1 });

module.exports = mongoose.model('ClanCampaign', clanCampaignSchema);
