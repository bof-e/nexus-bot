/**
 * Détecteur « storyArc » — famille Raconter (arc narratif, phase 5).
 * Un arc actif dont le prochain chapitre est dû (~20 h) → occasion
 * story.intro / story.beat / story.finale selon l'avancement.
 */
const StoryArcService = require('../../StoryArcService');

async function evaluate(situation, ctx) {
  const arc = await StoryArcService.dueArc(ctx.guildId);
  if (!arc) return [];

  const nextDay = arc.day + 1;
  const occasionType = nextDay === 1 ? 'story.intro'
    : nextDay >= arc.totalDays ? 'story.finale' : 'story.beat';

  return [{
    type: 'story.beat', family: 'raconter',
    dedupeKey: `story:${arc._id}:${nextDay}`,
    // relevance/timingFit à 0.85 : le score max (~0.72) doit dépasser theta
    // (~0.55), sinon chaque chapitre est structurellement "skipped" à jamais.
    relevance: 0.85, social: 0.6, timingFit: 0.85,
    targets: { channelId: arc.channelId || null },
    facts: {
      name: arc.name, epithet: arc.epithet, day: nextDay,
      total: arc.totalDays,
      guildName: ctx.client?.guilds?.cache?.get(ctx.guildId)?.name || 'le serveur',
    },
    // storyBeat seul : 'say' publierait le texte sans avancer l'arc et
    // consommerait la dedupeKey → arc bloqué. L'action est locale, toujours dispo.
    candidateActions: [
      { action: 'storyBeat', params: { arcId: String(arc._id), occasionType } },
    ],
    expiresAt: Date.now() + 6 * 3600_000,
  }];
}

module.exports = { id: 'storyArc', family: 'raconter', cooldownMs: 0, evaluate };
