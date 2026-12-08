/**
 * Détecteur « gamersConverge » — famille Rassembler.
 * ≥ 3 membres sur le même jeu en 20 min sans LFG ouvert pour ce jeu
 * → proposition avec bouton « Créer le LFG » (action lfgNudge).
 */
const LFGPost = require('../../../database/models/LFGPost');

const MIN_PLAYERS = 3;

async function evaluate(situation, ctx) {
  const now = Date.now();
  const occasions = [];

  for (const g of situation.playing || []) {
    if ((g.n || 0) < MIN_PLAYERS || !g.users?.length) continue;
    const game = g.game;

    // LFG déjà ouvert pour ce jeu ? (insensible à la casse)
    const open = await LFGPost.findOne({
      closed: false, expiresAt: { $gt: now },
      game: new RegExp(`^${game.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
    }).select('_id').lean().catch(() => null);
    if (open) continue;

    const day = new Date(now + 3600_000).toISOString().slice(0, 10);
    occasions.push({
      type: 'gamers.lfg', family: 'rassembler',
      dedupeKey: `gamers:${ctx.guildId}:${game.toLowerCase()}:${day}`,
      relevance: 0.75, social: 0.85, timingFit: 0.7,
      targets: { users: g.users.slice(0, 5), fromVoice: false },
      facts: { game, n: g.n, users: g.users.slice(0, 5) },
      candidateActions: [
        { action: 'lfgNudge', params: { game } },
        { action: 'say', params: { occasionType: 'gamers.callout' } },
      ],
      expiresAt: now + 20 * 60_000,
    });
  }
  return occasions.slice(0, 2); // au plus 2 convergences par passage
}

module.exports = { id: 'gamersConverge', family: 'rassembler', cooldownMs: 0, evaluate };
