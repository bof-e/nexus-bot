const mongoose = require('mongoose');

const rssFeedSchema = new mongoose.Schema({
  gameName:       { type: String, required: true, unique: true, trim: true },
  url:            { type: String, required: true, trim: true },
  channelId:      { type: String, default: null }, // salon spécifique optionnel
  enabled:        { type: Boolean, default: true },
  lastUpdateTime: { type: Number, default: 0 },
  lastItemKey:    { type: String, default: '' },
  lastTitle:      { type: String, default: '' },
  lastCheckedAt:  { type: Number, default: 0 },
  lastError:      { type: String, default: null },
  failCount:      { type: Number, default: 0 },
  addedBy:        { type: String, default: null },
}, { timestamps: true });

module.exports = mongoose.model('RSSFeed', rssFeedSchema);
