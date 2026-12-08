/**
 * Détecteur « comeback » — famille Reconnaître.
 * Retour après ≥ 7 jours de silence, marqué en base à l'écriture
 * (User.returnedAt / returnedAfterDays) : survit aux redémarrages et ne
 * dépend plus d'une fenêtre de messages. Max 1 occasion par passage,
 * dédup 7 j par personne via InitiativeLog.
 */
const User = require('../../../database/models/User');
const InitiativeLog = require('../../../database/models/InitiativeLog');

const WINDOW_MS = 48 * 3600_000; // un retour reste « frais » 48 h

async function evaluate(situation, ctx) {
  const now = Date.now();
  const users = await User.find({
    returnedAt: { $gt: now - WINDOW_MS },
    initiativeOptOut: { $ne: true },
  }).sort({ returnedAt: -1 }).limit(3).select('discordId username returnedAt returnedAfterDays').lean()
    .catch(() => []);

  const occasions = [];
  for (const u of users) {
    const day = new Date(u.returnedAt + 3600_000).toISOString().slice(0, 10);
    const dedupeKey = `comeback:${u.discordId}:${day}`;
    const already = await InitiativeLog.findOne({
      dedupeKey: { $regex: `^comeback:${u.discordId}:` },
      status: { $in: ['sent', 'scheduled', 'shadow'] },
    }).select('_id').lean().catch(() => null);
    if (already) continue;

    occasions.push({
      type: 'comeback.say', family: 'reconnaitre', dedupeKey,
      relevance: 0.7, social: 0.7, timingFit: 0.6,
      targets: { users: [u.discordId] },
      facts: { userId: u.discordId, name: u.username, days: u.returnedAfterDays || 7 },
      candidateActions: [{ action: 'say', params: {} }],
      expiresAt: now + 30 * 60_000,
    });
    break; // un retour à la fois
  }
  return occasions;
}

module.exports = { id: 'comeback', family: 'reconnaitre', cooldownMs: 0, evaluate };
