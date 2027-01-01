const mongoose = require('mongoose');

const gameSessionSchema = new mongoose.Schema({
  discordId: { type: String, required: true },
  gameName: { type: String, required: true },
  duration: { type: Number, default: 0 },
  sessionStart: { type: Number },
  playedAt: { type: Number, default: () => Date.now() },
  // Dernier moment où le bot a observé le joueur en train de jouer (heartbeat).
  lastSeenAt: { type: Number },
  // XP/mission crédités une seule fois pour la session (borne atomique).
  xpAwarded: { type: Boolean, default: false }
});

gameSessionSchema.index({ discordId: 1 });
gameSessionSchema.index({ gameName: 1 });
gameSessionSchema.index({ playedAt: 1 });
gameSessionSchema.index({ sessionStart: 1 });

module.exports = mongoose.model('GameSession', gameSessionSchema);
