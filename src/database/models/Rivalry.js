const mongoose = require('mongoose');

const rivalrySchema = new mongoose.Schema({
  guildId:    { type: String, required: true },
  userA:      { type: String, required: true }, // id trié (a < b)
  userB:      { type: String, required: true },
  winsA:      { type: Number, default: 0 },
  winsB:      { type: Number, default: 0 },
  encounters: { type: Number, default: 0 },
  series:     { type: String, default: null },   // 'A' | 'B' | null — qui porte la série
  seriesCount:{ type: Number, default: 0 },
  optOut:     { type: [String], default: [] },   // ids ayant refusé la rivalité
  lastAt:     { type: Number, default: Date.now },
  rewardDay:  { type: String, default: '' },
  rewardCount:{ type: Number, default: 0 },
}, { timestamps: true });

rivalrySchema.index({ guildId: 1, userA: 1, userB: 1 }, { unique: true });
rivalrySchema.index({ guildId: 1, userA: 1 });
rivalrySchema.index({ guildId: 1, userB: 1 });

module.exports = mongoose.model('Rivalry', rivalrySchema);
