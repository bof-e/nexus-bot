/**
 * Détecteur « lfgOrphan » — famille Rassembler.
 * Un LFG ouvert expire dans < 30 min avec < 2 joueurs → relance dans son salon.
 */
const LFGPost = require('../../../database/models/LFGPost');

async function evaluate(situation, ctx) {
  const now = Date.now();
  const posts = await LFGPost.find({
    closed: false,
    expiresAt: { $gt: now, $lt: now + 30 * 60_000 },
    players: { $size: { $lt: 2 } },
  }).limit(3).lean().catch(() => []);

  return posts.map(p => ({
    type: 'lfg.orphan', family: 'rassembler',
    dedupeKey: `lfgorphan:${p._id}`,
    relevance: 0.6, social: 0.6, timingFit: 0.8,
    targets: { channelId: p.channelId || null },
    facts: { game: p.game, participants: (p.players?.length || 0) + 1, lfgId: String(p._id) },
    candidateActions: [
      { action: 'callout', params: {} },
      { action: 'say', params: { occasionType: 'lfg.orphan' } },
    ],
    expiresAt: now + 15 * 60_000,
  }));
}

module.exports = { id: 'lfgOrphan', family: 'rassembler', cooldownMs: 0, evaluate };
