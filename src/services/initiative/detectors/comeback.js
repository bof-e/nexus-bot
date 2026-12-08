/**
 * Détecteur « comeback » — famille Reconnaître.
 * Retour d'un membre absent > 7 jours, mesuré en base
 * (lastMessageXP récent + lastMessageXPBefore vieux de > 7 j) : survit aux
 * redémarrages. Max 1 occasion par passage, dédup 7 j par personne.
 */
const User = require('../../../database/models/User');
const InitiativeLog = require('../../../database/models/InitiativeLog');

const ABSENCE_MS = 7 * 86400_000;
const FRESH_MS   = 12 * 3600_000; // dernier message il y a moins de 12 h

async function evaluate(situation, ctx) {
  const now = Date.now();
  const users = await User.find({
    lastMessageXP: { $gt: now - FRESH_MS, $lt: now - 3600_000 }, // message récent mais pas il y a <1h (bruit courant)
    lastMessageXPBefore: { $gt: 0, $lt: now - ABSENCE_MS },
    initiativeOptOut: { $ne: true },
  }).sort({ lastMessageXP: -1 }).limit(3).select('discordId username lastMessageXP lastMessageXPBefore').lean()
    .catch(() => []);

  const occasions = [];
  for (const u of users) {
    const day = new Date(now + 3600_000).toISOString().slice(0, 10);
    const dedupeKey = `comeback:${u.discordId}:${day}`;
    // Déjà annoncé dans les 7 derniers jours ?
    const already = await InitiativeLog.findOne({ dedupeKey: { $regex: `^comeback:${u.discordId}:` }, status: { $in: ['sent', 'scheduled', 'shadow'] } })
      .select('_id').lean().catch(() => null);
    if (already) continue;

    occasions.push({
      type: 'comeback.say', family: 'reconnaitre', dedupeKey,
      relevance: 0.7, social: 0.7, timingFit: 0.6,
      targets: { users: [u.discordId] },
      facts: {
        userId: u.discordId, name: u.username,
        days: Math.round((u.lastMessageXP - u.lastMessageXPBefore) / 86400_000),
      },
      candidateActions: [{ action: 'say', params: {} }],
      expiresAt: now + 30 * 60_000,
    });
    break; // un retour à la fois
  }
  return occasions;
}

module.exports = { id: 'comeback', family: 'reconnaitre', cooldownMs: 0, evaluate };
