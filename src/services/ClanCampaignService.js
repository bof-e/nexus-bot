const ClanCampaign = require('../database/models/ClanCampaign');
const ClanRepository = require('../database/ClanRepository');
const ClanDailyXP    = require('../database/models/ClanDailyXP');
const VoiceSession   = require('../database/models/VoiceSession');
const UserRepository = require('../database/UserRepository');
const embedBuilder   = require('../utils/embedBuilder');
const logger         = require('../utils/logger');

/**
 * Campagne de clans hebdomadaire (fonction 'campagne_clans').
 * - Lundi : 3 objectifs bornés choisis d'après l'activité (catalogue fermé)
 * - Chaque soir : bulletin des scores partiels
 * - Dimanche : calcul des scores, bonus XP de clan au clan vainqueur
 *
 * Les objectifs viennent d'un catalogue fixe — l'IA choisit lesquels et
 * leurs cibles, jamais de récompense hors barème.
 */

// Catalogue borné : type → label, unité, cible max
const OBJECTIVE_CATALOG = {
  voice_minutes:  { label: 'Temps vocal cumulé des membres du clan', unit: 'min',     maxTarget: 1200 },
  clan_xp:        { label: 'XP de clan gagnée pendant la semaine',   unit: 'XP',      maxTarget: 500 },
  active_members: { label: 'Membres distincts du clan en vocal',     unit: 'membres', maxTarget: 10 },
};

const DEFAULT_OBJECTIVES = [
  { type: 'voice_minutes',  target: 600 },
  { type: 'clan_xp',        target: 200 },
  { type: 'active_members', target: 5 },
];

function weekKey(d = new Date()) {
  const x = new Date(d); x.setDate(x.getDate() - x.getDay() + 1); // lundi
  return x.toISOString().slice(0, 10);
}

/** Les 7 jours 'YYYY-MM-DD' (heure de Cotonou) de la semaine commencée à weekStart. */
function weekDays(weekStart) {
  const days = [];
  const base = new Date(weekStart + 'T00:00:00Z').getTime();
  for (let i = 0; i < 7; i++) {
    days.push(new Date(base + i * 86400_000 + 3600_000).toISOString().slice(0, 10));
  }
  return days;
}

/** Choisit 3 objectifs dans le catalogue — IA si dispo, sinon défauts. */
async function pickObjectives() {
  try {
    const LLMService = require('./ai/LLMService');
    const json = await LLMService.generateJSON({
      purpose: 'initiative',
      system: 'Choisis 3 objectifs de campagne de clan pour un serveur Discord gaming. Réponds en JSON uniquement.',
      prompt: `Catalogue (type → label/unité/targetMax) : ${JSON.stringify(
        Object.fromEntries(Object.entries(OBJECTIVE_CATALOG).map(([k, v]) => [k, `${v.label} (${v.unit}, max ${v.maxTarget})`]))
      )}\nChoisis 3 types DIFFÉRENTS et une cible raisonnable pour chacun.\nFormat : { "objectifs": [{ "type": "...", "target": n }] }`,
      schemaHint: '{ "objectifs": [{ "type": "", "target": 0 }] }',
      tier: 'chat',
      allowFallback: false,
    });
    const list = Array.isArray(json?.objectifs) ? json.objectifs : [];
    const picked = [];
    const used = new Set();
    for (const o of list) {
      const cat = OBJECTIVE_CATALOG[o.type];
      if (!cat || used.has(o.type) || picked.length >= 3) continue;
      used.add(o.type);
      const target = Math.min(Math.max(parseInt(o.target, 10) || 0, 1), cat.maxTarget);
      picked.push({ type: o.type, label: cat.label, unit: cat.unit, target });
    }
    if (picked.length === 3) return picked;
  } catch {}
  return DEFAULT_OBJECTIVES.map(o => ({ ...o, ...OBJECTIVE_CATALOG[o.type] }));
}

async function clansChannel(client) {
  const channelId = await UserRepository.getSetting('clans_channel_id')
    || client.channels.cache.find(c => c.name?.includes('clan'))?.id;
  return channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
}

function objectivesLines(objectives) {
  return (objectives || DEFAULT_OBJECTIVES.map(o => ({ ...o, ...OBJECTIVE_CATALOG[o.type] })))
    .map(o => `• **${o.label}** — objectif : ${o.target} ${o.unit}`).join('\n');
}

async function startWeek(client) {
  const Features = require('./ai/Features');
  if (!(await Features.isEnabled('campagne_clans'))) return;
  const guildId = client.guilds.cache.first()?.id;
  if (!guildId) return;
  const key = weekKey();
  const exists = await ClanCampaign.findOne({ guildId, weekStart: key }).catch(() => null);
  if (exists) return;

  const clans = await ClanRepository.findAll();
  if (!clans.length) return;

  const objectives = await pickObjectives();
  await ClanCampaign.create({
    guildId, weekStart: key,
    objectives,
    progress: Object.fromEntries(clans.map(c => [c._id.toString(), 0])),
  });

  const channel = await clansChannel(client);
  if (channel?.isTextBased()) {
    await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
      .setTitle('🏰 Campagne des clans — semaine ' + key)
      .setDescription(`Nouveau défi collectif !\n\n${objectivesLines(objectives)}\n\nLe clan avec le meilleur score dimanche gagne **+100 XP de clan**.`)],
      allowedMentions: { parse: [] } }).catch(() => {});
  }
  logger.info(`[Clans] Campagne ${key} démarrée (${clans.length} clans)`);
}

/**
 * Score d'un clan sur la semaine : somme de min(métrique/objectif, 1)
 * pour chaque objectif de la campagne.
 */
async function computeScores(guildId, weekStart, objectives = null) {
  const clans = await ClanRepository.findAll();
  const days = weekDays(weekStart);
  const startMs = new Date(weekStart + 'T00:00:00Z').getTime() - 3600_000; // marge TZ
  const endMs = startMs + 8 * 86400_000;

  // XP de clan par jour sur la semaine (une requête groupée)
  const xpByClan = {};
  const xpRows = await ClanDailyXP.aggregate([
    { $match: { clanId: { $in: clans.map(c => c._id.toString()) }, day: { $in: days } } },
    { $group: { _id: '$clanId', xp: { $sum: '$xp' } } },
  ]).catch(() => []);
  for (const r of xpRows) xpByClan[r._id] = r.xp;

  const scores = {};
  for (const clan of clans) {
    const members = clan.members || [];
    const sessions = members.length
      ? await VoiceSession.find({ guildId, discordId: { $in: members }, joinedAt: { $gte: startMs, $lt: endMs } })
          .select('discordId durationSec').lean().catch(() => [])
      : [];
    const voiceMin   = sessions.reduce((s, x) => s + x.durationSec, 0) / 60;
    const activeMembers = new Set(sessions.map(s => s.discordId)).size;
    const clanXp = xpByClan[clan._id.toString()] || 0;

    const metrics = { voice_minutes: voiceMin, clan_xp: clanXp, active_members: activeMembers };
    let score = 0;
    for (const o of (objectives || DEFAULT_OBJECTIVES.map(x => ({ ...x, ...OBJECTIVE_CATALOG[x.type] })))) {
      score += Math.min((metrics[o.type] || 0) / (o.target || 1), 1);
    }
    scores[clan._id.toString()] = Math.round(score * 1000) / 1000;
  }
  return scores;
}

/** Bulletin du soir : scores partiels du clan en tête (lun–sam). */
async function bulletin(client) {
  const Features = require('./ai/Features');
  if (!(await Features.isEnabled('campagne_clans'))) return;
  const guildId = client.guilds.cache.first()?.id;
  if (!guildId) return;
  const key = weekKey();
  const campaign = await ClanCampaign.findOne({ guildId, weekStart: key, status: 'active' }).catch(() => null);
  if (!campaign) return;

  const scores = await computeScores(guildId, key, campaign.objectives);
  const clans = await ClanRepository.findAll();
  const byId = Object.fromEntries(clans.map(c => [c._id.toString(), c]));
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (!ranked.length) return;

  const lines = ranked.map(([id, s], i) => {
    const c = byId[id];
    return `${['🥇', '🥈', '🥉'][i]} **[${c?.tag || '???'}] ${c?.name || id}** — ${s.toFixed(1)} pts`;
  });

  const channel = await clansChannel(client);
  if (channel?.isTextBased()) {
    await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
      .setTitle('📊 Bulletin de campagne — ' + key)
      .setDescription(lines.join('\n') + '\n\n_Le classement final est calculé dimanche soir._')
      .setTimestamp()], allowedMentions: { parse: [] } }).catch(() => {});
  }
}

async function finishWeek(client) {
  const Features = require('./ai/Features');
  if (!(await Features.isEnabled('campagne_clans'))) return;
  const guildId = client.guilds.cache.first()?.id;
  if (!guildId) return;
  const key = weekKey(new Date(Date.now() - 6 * 86400_000)); // campagne de la semaine écoulée
  const campaign = await ClanCampaign.findOne({ guildId, weekStart: key, status: 'active' }).catch(() => null);
  if (!campaign) return;

  const scores = await computeScores(guildId, key, campaign.objectives);
  campaign.progress = scores;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const winnerId = ranked[0]?.[0];
  campaign.status = 'termine';
  campaign.winnerId = winnerId || null;
  await campaign.save().catch(() => {});

  if (winnerId) {
    await ClanRepository.addXP(winnerId, 100).catch(() => {});
    const clan = await ClanRepository.findById(winnerId).catch(() => null);
    const channel = await clansChannel(client);
    if (channel?.isTextBased()) {
      await channel.send({ embeds: [embedBuilder.base(0xF1C40F)
        .setTitle('🏆 Campagne terminée')
        .setDescription(`Le clan **[${clan?.tag || '???'}] ${clan?.name || winnerId}** remporte la semaine !\n+100 XP de clan — GG à tous les participants.`)],
        allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
  logger.info(`[Clans] Campagne ${key} terminée — gagnant ${winnerId || 'aucun'}`);
}

module.exports = { startWeek, finishWeek, bulletin, computeScores, pickObjectives, weekKey, OBJECTIVE_CATALOG };
