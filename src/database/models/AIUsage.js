const mongoose = require('mongoose');

const aiUsageSchema = new mongoose.Schema({
  date:             { type: String, required: true, unique: true }, // 'YYYY-MM-DD' (UTC)
  requests:         { type: Number, default: 0 },
  inputTokens:      { type: Number, default: 0 },
  cachedTokens:     { type: Number, default: 0 },
  outputTokens:     { type: Number, default: 0 },
  estimatedUsd:     { type: Number, default: 0 },
  embeddingCalls:   { type: Number, default: 0 },
  fallbackRequests: { type: Number, default: 0 },
  // Ventilation par finalité : { chat: n, initiative: n, recap: n, memory: n… }
  byPurpose:        { type: mongoose.Schema.Types.Mixed, default: {} },
});

module.exports = mongoose.model('AIUsage', aiUsageSchema);
