/**
 * Détecteur « territoryWar » — famille Rivaliser.
 * Les deux premiers clans de la course du jour sont à < 15 % d'XP
 * → annonce de guerre de territoire.
 */
async function evaluate(situation, ctx) {
  const race = situation.clanRace || [];
  if (race.length < 2) return [];
  const [a, b] = race;
  if (!a.xp || b.xp >= a.xp) return [];
  const gapRatio = (a.xp - b.xp) / a.xp;
  if (gapRatio > 0.15) return [];

  const day = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
  return [{
    type: 'territory.war', family: 'rivaliser',
    dedupeKey: `war:${ctx.guildId}:${a.clanId}:${b.clanId}:${day}`,
    relevance: 0.65, social: 0.7, timingFit: 0.6,
    targets: { clanIds: [a.clanId, b.clanId] },
    facts: { tagA: a.tag, tagB: b.tag, gap: a.xp - b.xp },
    candidateActions: [{ action: 'say', params: {} }],
    expiresAt: Date.now() + 60 * 60_000,
  }];
}

module.exports = { id: 'territoryWar', family: 'rivaliser', cooldownMs: 0, evaluate };
