/**
 * Détecteur « patchDrop » — famille Actualité.
 * Un patch note indexé (RSSUpdate < 24 h) dont le jeu est lancé par ≥ 1
 * membre en ce moment → occasion de quiz de patch (quiz_flash existant,
 * qui privilégie déjà les questions issues des patch notes).
 */
const RSSUpdate = require('../../../database/models/RSSUpdate');

const MAX_AGE_MS = 24 * 3600_000;

async function evaluate(situation, ctx) {
  const now = Date.now();
  const recent = await RSSUpdate.find({ updateTime: { $gt: now - MAX_AGE_MS } })
    .sort({ updateTime: -1 }).limit(5).lean().catch(() => []);
  if (!recent.length || !situation.playing?.length) return [];

  const occasions = [];
  for (const patch of recent) {
    const game = patch.gameName;
    const players = situation.playing.filter(p =>
      p.game?.toLowerCase().includes(game.toLowerCase()) ||
      game.toLowerCase().includes(p.game?.toLowerCase() || '~~')
    );
    if (!players.length) continue;

    const hours = Math.max(1, Math.round((now - patch.updateTime) / 3600_000));
    const day = new Date(now + 3600_000).toISOString().slice(0, 10);
    occasions.push({
      type: 'patch.quiz', family: 'actualite',
      dedupeKey: `patch:${ctx.guildId}:${game.toLowerCase()}:${day}`,
      relevance: 0.8, social: 0.6, timingFit: 0.85,
      targets: {},
      facts: { game, hours, players: players.reduce((n, p) => n + p.n, 0) },
      candidateActions: [
        { action: 'patchQuiz', params: { eventId: 'quiz_flash' } },
        { action: 'say', params: { occasionType: 'patch.quiz' } },
      ],
      expiresAt: now + 6 * 3600_000,
    });
    break; // un patch à la fois
  }
  return occasions;
}

module.exports = { id: 'patchDrop', family: 'actualite', cooldownMs: 0, evaluate };
