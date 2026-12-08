const mongoose = require('mongoose');

const memoryItemSchema = new mongoose.Schema({
  guildId:         { type: String, required: true },
  kind:            { type: String, enum: ['user_fact', 'kb_chunk', 'lore'], required: true },
  discordId:       { type: String, default: null }, // null pour kb_chunk
  category:        { type: String, enum: ['jeu', 'rang', 'plateforme', 'preference', 'horaire', 'autre'], default: 'autre' },
  text:            { type: String, required: true, maxlength: 1000 }, // user_fact ≤300 côté code, kb_chunk jusqu'à ~1000
  source:          { type: String, default: '' },
  embedding:       { type: [Number], select: false }, // ~6 Ko/doc en tableau de nombres
  embeddingModel:  { type: String, default: '' },
  embeddingDim:    { type: Number, default: 0 },
  status:          { type: String, enum: ['pending', 'ready'], default: 'pending' },
  expiresAt:       { type: Date }, // patch notes : 90 jours (TTL)
}, { timestamps: true });

memoryItemSchema.index({ text: 'text' });           // secours par mots-clés
memoryItemSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // TTL
// L'index vectoriel Atlas « memory_vector » se crée à la main dans Atlas (phase 3 prérequis)

module.exports = mongoose.model('MemoryItem', memoryItemSchema);
