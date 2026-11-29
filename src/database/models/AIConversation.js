const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  role:    { type: String, enum: ['user', 'model'], required: true },
  content: { type: String, required: true },
  author:  { type: String },
  ts:      { type: Number, default: () => Date.now() },
}, { _id: false });

const aiConversationSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true },
  messages:  { type: [messageSchema], default: [] },
  summary:   { type: String, default: '' }, // résumé des messages évincés par le $slice
  updatedAt: { type: Date, default: Date.now },
});

// TTL : MongoDB supprime automatiquement l'historique après 2h d'inactivité.
aiConversationSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 7200 });

module.exports = mongoose.model('AIConversation', aiConversationSchema);
