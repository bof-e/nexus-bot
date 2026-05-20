const mongoose = require('mongoose');

const eventConfigSchema = new mongoose.Schema({
  eventId:         { type: String, required: true, unique: true },
  enabled:         { type: Boolean, default: false },
  channelId:       { type: String, default: null },      // null = salon général par défaut
  minIntervalH:    { type: Number, default: 4 },          // intervalle min entre deux déclenchements
  maxIntervalH:    { type: Number, default: 12 },         // intervalle max
  lastTriggeredAt: { type: Number, default: 0 },          // timestamp du dernier déclenchement
});

module.exports = mongoose.model('EventConfig', eventConfigSchema);
