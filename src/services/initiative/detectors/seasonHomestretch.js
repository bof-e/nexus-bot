/**
 * Détecteur « seasonHomestretch » — famille Saisonnier.
 * Saison en cours depuis 25-40 jours (durée non stockée : proxy) et
 * écart top2 < 500 XP → dernière ligne droite. Candidats : XP Rush
 * (si l'événement est activé) ou simple annonce.
 */
const UserRepository = require('../../../database/UserRepository');
const User = require('../../../database/models/User');

const SEASON_DAYS = 30;
const WINDOW = [25, 40]; // âge de saison où le détecteur s'active
const PODIUM_GAP = 500;

async function evaluate(situation, ctx) {
  let start = parseInt(await UserRepository.getSetting('season_start').catch(() => '0'), 10);
  if (!start) {
    // Première initialisation : la saison court depuis maintenant
    start = Date.now();
    await UserRepository.setSetting('season_start', String(start)).catch(() => {});
    return [];
  }
  const ageDays = (Date.now() - start) / 86400_000;
  if (ageDays < WINDOW[0] || ageDays > WINDOW[1]) return [];

  const top = await User.find().sort({ xp: -1 }).limit(3).select('discordId xp').lean().catch(() => []);
  if (top.length < 3 || top[0].xp - top[1].xp > PODIUM_GAP) return [];
  const gap = top[1].xp - top[2].xp;

  const day = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
  const hoursLeft = Math.max(1, Math.round((SEASON_DAYS - ageDays) * 24));
  return [{
    type: 'season.homestretch', family: 'saisonnier',
    dedupeKey: `season:${ctx.guildId}:${day}`,
    relevance: 0.85, social: 0.75, timingFit: 0.9,
    targets: {},
    facts: { hours: hoursLeft, gap, ageDays: Math.round(ageDays) },
    candidateActions: [
      { action: 'launchEvent', params: { eventId: 'xp_rush' } },
      { action: 'say', params: {} },
    ],
    expiresAt: Date.now() + 12 * 3600_000,
  }];
}

module.exports = { id: 'seasonHomestretch', family: 'saisonnier', cooldownMs: 0, evaluate };
