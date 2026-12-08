/**
 * Détecteur « hot » — famille Surfer.
 * Ambiance « chaud » (ratio ≥ 1.6 vs baseline). En phase 2 : journalise
 * seulement (actions candidates = say). La phase 3 y branchera launchEvent.
 */
const dayBucket = (t = Date.now()) => new Date(t + 3600_000).toISOString().slice(0, 10);

async function evaluate(situation, ctx) {
  if (situation.mood !== 'chaud' || situation.ratio == null) return [];
  const now = Date.now();
  const bucket = Math.floor(now / (30 * 60_000)); // un épisode chaud max / 30 min
  const dedupeKey = `hot:${ctx.guildId}:${bucket}`;

  // Les pics ≥ 2× sont du ressort de riseOfActivity (vrais événements) ;
  // ici on se contente d'une remarque d'ambiance.
  return [{
    type: 'hot.say', family: 'surfer', dedupeKey,
    relevance: 0.5, social: 0.6,
    timingFit: 0.95, // c'est LE bon moment par définition
    targets: {},
    facts: { ratio: situation.ratio, authors: situation.authors, voice: situation.voice },
    candidateActions: [{ action: 'say', params: { occasionType: 'hot.say' } }],
    expiresAt: now + 15 * 60_000,
  }];
}

module.exports = { id: 'hot', family: 'surfer', cooldownMs: 0, evaluate };
