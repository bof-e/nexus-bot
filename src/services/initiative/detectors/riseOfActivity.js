/**
 * Détecteur « riseOfActivity » — famille Surfer.
 * Pic inhabituel (ratio ≥ 2 vs baseline, ≥ 5 auteurs) → occasion de lancer
 * un vrai événement (raid, XP Rush) via RandomEventService.launch.
 */
async function evaluate(situation, ctx) {
  if (situation.mood !== 'chaud' || situation.ratio == null || situation.ratio < 2.0) return [];
  if ((situation.authors || 0) < 5) return [];
  const now = Date.now();
  const bucket = Math.floor(now / (30 * 60_000));
  return [{
    type: 'hot.raid', family: 'surfer',
    dedupeKey: `rise:${ctx.guildId}:${bucket}`,
    relevance: 0.8, social: 0.7, timingFit: 0.95,
    targets: {},
    facts: { ratio: situation.ratio, authors: situation.authors, voice: situation.voice },
    candidateActions: [
      { action: 'launchEvent', params: { eventId: 'boss_raid', occasionType: 'hot.raid' } },
      { action: 'launchEvent', params: { eventId: 'xp_rush', occasionType: 'hot.xp_rush' } },
      { action: 'say', params: { occasionType: 'hot.raid' } },
    ],
    expiresAt: now + 15 * 60_000,
  }];
}

module.exports = { id: 'riseOfActivity', family: 'surfer', cooldownMs: 0, evaluate };
