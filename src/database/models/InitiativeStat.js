const mongoose = require('mongoose');

// Poids adaptatifs par type d'initiative et par salon (phase 4).
// weight ∈ [0.3, 1.5], ewmaOutcome = moyenne mobile du score de résultat.
const initiativeStatSchema = new mongoose.Schema({
  key:          { type: String, required: true, unique: true }, // 'type:<id>' | 'channel:<id>'
  weight:       { type: Number, default: 1 },
  n:            { type: Number, default: 0 },
  ewmaOutcome:  { type: Number, default: 0.5 },
  suspended:    { type: Boolean, default: false },
  updatedAt:    { type: Date, default: Date.now },
});

module.exports = mongoose.model('InitiativeStat', initiativeStatSchema);
