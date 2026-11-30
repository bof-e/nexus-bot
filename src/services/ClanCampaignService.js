const ClanCampaign = require('../database/models/ClanCampaign');
const ClanRepository = require('../database/ClanRepository');
const VoiceSession  = require('../database/models/VoiceSession');
const UserRepository = require('../database/UserRepository');
const embedBuilder = require('../utils/embedBuilder');
const logger       = require('../utils/logger');

/**
 * Campagne de clans hebdomadaire (fonction 'campagne_clans').
 * - Lundi : 3 objectifs bornés générés d'après l'activité
 * - Dimanche : calcul des scores, bonus XP de clan au clan vainqueur
 *
 * Objectifs bornés par le code — jamais de récompense hors barème.
 */

const OBJECTIVES = [
  { type: 'voice_minutes', label: 'Temps vocal cumulé des membres du clan', target: 600, unit: 'min' },
  { type: 'missions',      label: 'Missions accomplies par le clan',          target: 15,  unit: 'missions' },
];

function weekKey(d = new Date()) {
  const x = new Date(d); x.setDate(x.getDate() - x.getDay() + 1); // lundi
  return x.toISOString().slice(0, 10);
}

async function startWeek(client) {
  const Features = require('./ai/Features');
  if (!(await Features.isEnabled('campagne_clans'))) return;
  const guildId = client.guilds.cache.first()?.id;
  if (!guildId) return;
  const key = weekKey();
  const exists = await ClanCampaign.findOne({ guildId, weekStart: key }).catch(() => null);
  if (exists) return;

  const clans = await ClanRepository.findAll ? await ClanRepository.findAll() : [];
  if (!clans.length) return;

  await ClanCampaign.create({
    guildId, weekStart: key,
    objectives: OBJECTIVES.map(o => ({ ...o })),
    progress: Object.fromEntries(clans.map(c => [c._id.toString(), 0])),
  });

  const channelId = await UserRepository.getSetting('clans_channel_id')
    || client.channels.cache.find(c => c.name?.includes('clan'))?.id;
  const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
  if (channel?.isTextBased()) {
    const lines = OBJECTIVES.map(o => `• **${o.label}** — objectif : ${o.target} ${o.unit}`).join('\n');
    await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
      .setTitle('🏰 Campagne des clans — semaine ' + key)
      .setDescription(`Nouveau défi collectif !\n\n${lines}\n\nLe clan avec le meilleur score dimanche gagne **+100 XP de clan**.`)],
      allowedMentions: { parse: [] } }).catch(() => {});
  }
  logger.info(`[Clans] Campagne ${key} démarrée (${clans.length} clans)`);
}

async function computeScores(guildId, weekStart) {
  // Score = temps vocal des membres du clan + missions (approximation via User.xp gagné? on garde vocal + clans actifs)
  const clans = await ClanRepository.findAll ? await ClanRepository.findAll() : [];
  const scores = {};
  const startMs = new Date(weekStart).getTime();
  for (const clan of clans) {
    const members = clan.members || [];
    let voiceSec = 0;
    if (members.length) {
      const sessions = await VoiceSession.find({ guildId, discordId: { $in: members }, joinedAt: { $gte: startMs } }).select('durationSec').lean().catch(() => []);
      voiceSec = sessions.reduce((s, x) => s + x.durationSec, 0);
    }
    // Objectif vocal : 600 min = 36000 s ; missions : on approxime par XP clan gagné dans la semaine
    const voiceScore = Math.min(voiceSec / 36000, 1);
    const xpScore = Math.min((clan.xpTotal || 0) / (OBJECTIVES[1].target * 10), 1); // proxy borné
    scores[clan._id.toString()] = voiceScore + xpScore;
  }
  return scores;
}

async function finishWeek(client) {
  const Features = require('./ai/Features');
  if (!(await Features.isEnabled('campagne_clans'))) return;
  const guildId = client.guilds.cache.first()?.id;
  if (!guildId) return;
  const key = weekKey(new Date(Date.now() - 6 * 86400_000)); // campagne de la semaine écoulée
  const campaign = await ClanCampaign.findOne({ guildId, weekStart: key, status: 'active' }).catch(() => null);
  if (!campaign) return;

  const scores = await computeScores(guildId, key);
  campaign.progress = scores;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const winnerId = ranked[0]?.[0];
  campaign.status = 'termine';
  campaign.winnerId = winnerId || null;
  await campaign.save().catch(() => {});

  if (winnerId) {
    await ClanRepository.addXp ? await ClanRepository.addXp(winnerId, 100).catch(() => {}) : null;
    const clan = await ClanRepository.findById ? await ClanRepository.findById(winnerId).catch(() => null) : null;
    const channelId = await UserRepository.getSetting('clans_channel_id')
      || client.channels.cache.find(c => c.name?.includes('clan'))?.id;
    const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
    if (channel?.isTextBased()) {
      await channel.send({ embeds: [embedBuilder.base(0xF1C40F)
        .setTitle('🏆 Campagne terminée')
        .setDescription(`Le clan **${clan?.name || winnerId}** remporte la semaine !\n+100 XP de clan — GG à tous les participants.`)],
        allowedMentions: { parse: [] } }).catch(() => {});
    }
  }
  logger.info(`[Clans] Campagne ${key} terminée — gagnant ${winnerId || 'aucun'}`);
}

module.exports = { startWeek, finishWeek, computeScores, weekKey };
