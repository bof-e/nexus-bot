/**
 * Détecteur « clanLag » — famille Rivaliser.
 * Clan dont l'XP des 7 derniers jours (ClanDailyXP) est < 60 % du leader,
 * sans ralliement depuis 7 jours → message + contrat mercenaire subventionné
 * Nexus (≤ 300 coins, trésorerie). Cooldown 7 j par clan (dedupeKey hebdo).
 */
const ClanDailyXP = require('../../../database/models/ClanDailyXP');
const Clan = require('../../../database/models/Clan');
const InitiativeRepository = require('../../../database/InitiativeRepository');

const LAG_RATIO = 0.6;
const CONTRACT_COINS = 300;
const CONTRACT_XP = 2000;

function weekBucket(t = Date.now()) {
  // Semaine ISO approximative : année-semaine
  const d = new Date(t + 3600_000);
  const onejan = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - onejan) / 86400_000) + onejan.getUTCDay() + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

async function evaluate(situation, ctx) {
  const now = Date.now();
  const since = now - 7 * 86400_000;
  const days = [];
  for (let i = 0; i < 7; i++) days.push(new Date(now - i * 86400_000 + 3600_000).toISOString().slice(0, 10));

  const rows = await ClanDailyXP.aggregate([
    { $match: { day: { $in: days }, xp: { $gt: 0 } } },
    { $group: { _id: '$clanId', xp: { $sum: '$xp' } } },
    { $sort: { xp: -1 } },
  ]).catch(() => []);
  if (rows.length < 2) return [];

  const leader = rows[0];
  const lagging = rows.slice(1).filter(r => r.xp < leader.xp * LAG_RATIO && r.xp > 0);
  if (!lagging.length) return [];

  const clans = await Clan.find({ _id: { $in: lagging.map(r => r._id) } }).select('name tag members').lean().catch(() => []);
  const byId = Object.fromEntries(clans.map(c => [String(c._id), c]));
  const week = weekBucket(now);
  const occasions = [];

  for (const r of lagging.slice(0, 2)) {
    const clan = byId[String(r._id)];
    if (!clan) continue;
    const dedupeKey = `clan.lag:${r._id}:${week}`;
    // Déjà rallié cette semaine ? (réservation passée, même clé)
    occasions.push({
      type: 'clan.lag', family: 'rivaliser', dedupeKey,
      relevance: 0.75, social: 0.8, timingFit: 0.6,
      targets: { clanIds: [String(r._id)] },
      facts: {
        clanId: String(r._id), tag: clan.tag, name: clan.name,
        leaderTag: situation.clanRace?.[0]?.tag || '???',
        gap: leader.xp - r.xp, pct: Math.round((r.xp / leader.xp) * 100),
        week,
      },
      candidateActions: [
        { action: 'rallyClan', params: { clanId: String(r._id), tag: clan.tag, name: clan.name, reward: CONTRACT_COINS, xpTarget: CONTRACT_XP } },
        { action: 'say', params: { occasionType: 'clan.lag' } },
      ],
      expiresAt: now + 60 * 60_000,
    });
  }
  return occasions;
}

module.exports = { id: 'clanLag', family: 'rivaliser', cooldownMs: 0, evaluate };
