/**
 * Détecteur « duelRematch » — famille Rivaliser.
 * Deux membres avec ≥ 3 duels enregistrés et une activité < 24 h → belle à relancer.
 * Les paires où l'un des deux a opt-out de la rivalité sont ignorées.
 */
const Rivalry = require('../../../database/models/Rivalry');
const User = require('../../../database/models/User');

async function evaluate(situation, ctx) {
  const day = new Date().toISOString().slice(0, 10);
  const rows = await Rivalry.find({
    encounters: { $gte: 3 },
    lastAt: { $gt: Date.now() - 24 * 3600_000 },
  }).limit(10).lean().catch(() => []);

  const out = [];
  for (const r of rows) {
    if ((r.optOut || []).length) continue; // un opt-out tue la paire
    const users = await User.find({ discordId: { $in: [r.userA, r.userB] } })
      .select('discordId username globalName tag').lean().catch(() => []);
    const byId = Object.fromEntries(users.map(u => [String(u.discordId), u]));
    const name = id => byId[id]?.globalName || byId[id]?.username || byId[id]?.tag || `<@${id}>`;
    const score = `${Math.min(r.winsA, r.winsB)}-${Math.max(r.winsA, r.winsB)}`;
    out.push({
      type: 'duel.rematch', family: 'rivaliser',
      dedupeKey: `duelrematch:${r.userA}:${r.userB}:${day}`,
      relevance: 0.65, social: 0.7, timingFit: 0.75,
      targets: { users: [r.userA, r.userB] },
      facts: {
        a: name(r.userA), b: name(r.userB),
        aId: r.userA, bId: r.userB,
        score, n: r.encounters,
      },
      candidateActions: [
        { action: 'proposeDuel', params: { challengerId: r.userA, targetId: r.userB } },
        { action: 'say', params: { occasionType: 'duel.rematch' } },
      ],
      expiresAt: Date.now() + 6 * 3600_000,
    });
  }
  return out;
}

module.exports = { id: 'duelRematch', family: 'rivaliser', cooldownMs: 0, evaluate };
