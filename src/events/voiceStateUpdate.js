const { PermissionFlagsBits, ChannelType } = require('discord.js');
const ClanRepository      = require('../database/ClanRepository');
const VoiceTerritory      = require('../database/models/VoiceTerritory');
const VoiceTrackerService = require('../services/VoiceTrackerService');
const config              = require('../../config');
const logger              = require('../utils/logger');

// Map des salons temporaires : channelId → { ownerId, clanId? }
const tempChannels = new Map();

// Suivi du temps vocal par clan : channelId → { clanId, startTs, memberCount }
const _voiceTracking = new Map();

// Bonus XP de clan par minute de contrôle territorial
const TERRITORY_XP_PER_MIN = 2;

module.exports = {
  name: 'voiceStateUpdate',
  // Exposé pour le cron de crédit territorial (1/min) — channelId → { clanId, startTs }
  territoryTracking: _voiceTracking,
  territoryXpPerMin: TERRITORY_XP_PER_MIN,
  async execute(oldState, newState, client) {
    // Suivi vocal (métadonnées) — EN PREMIER, avant le `return` anticipé plus bas.
    try {
      await VoiceTrackerService.onVoiceStateUpdate(oldState, newState);
    } catch (e) {
      logger.warn('[Voice] VoiceTracker erreur : ' + e.message);
    }

    const guild = newState.guild || oldState.guild;

    // Bus : faits vocaux (observationnels)
    try {
      const member = newState.member || oldState.member;
      if (guild?.id && member && !member.user?.bot) {
        const NexusBus = require('../services/NexusBus');
        if (!oldState.channelId && newState.channelId) {
          NexusBus.publish('voice.joined', { guildId: guild.id, actors: [member.id], channelId: newState.channelId });
        } else if (oldState.channelId && !newState.channelId) {
          NexusBus.publish('voice.left', { guildId: guild.id, actors: [member.id], channelId: oldState.channelId });
        }
      }
    } catch {}

    // ── 1. Création automatique de salon temporaire (Hub) ─────────────────
    const hubChannelId = config.channels.voiceHub;
    if (hubChannelId && newState.channelId === hubChannelId && newState.member) {
      try {
        const member = newState.member;
        const parent = newState.channel?.parentId ?? null;
        const clan   = await ClanRepository.findByMember(member.id).catch(() => null);
        const name   = clan ? `[${clan.tag}] ${member.displayName}` : `🎮 ${member.displayName}`;

        const tempChannel = await guild.channels.create({
          name,
          type: ChannelType.GuildVoice,
          parent,
          permissionOverwrites: [
            { id: member.id, allow: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers] },
            { id: guild.id,  allow: [PermissionFlagsBits.Connect, PermissionFlagsBits.Speak] },
          ],
          userLimit: 10,
        });

        await member.voice.setChannel(tempChannel);
        tempChannels.set(tempChannel.id, { ownerId: member.id, clanId: clan?._id?.toString() ?? null });
        logger.info('[Voice] Salon temporaire créé : ' + tempChannel.name);
      } catch (e) {
        logger.warn('[Voice] Création salon temp impossible : ' + e.message);
      }
    }

    // ── 2. Suppression quand le salon se vide ─────────────────────────────
    if (oldState.channelId && tempChannels.has(oldState.channelId)) {
      const channel = oldState.channel;
      if (channel && channel.members.size === 0) {
        try {
          await channel.delete('Salon temporaire vide');
          tempChannels.delete(oldState.channelId);
          _voiceTracking.delete(oldState.channelId);
          logger.info('[Voice] Salon temporaire supprimé : ' + channel.name);
        } catch (e) {
          logger.warn('[Voice] Suppression impossible : ' + e.message);
        }
      }
    }

    // ── 3. Capture de territoire — suivi du clan dominant ─────────────────
    const channelId = newState.channelId || oldState.channelId;
    const channel   = newState.channel || oldState.channel;
    if (!channel || !tempChannels.has(channelId)) return;

    try {
      await _updateTerritory(guild, channel, channelId);
    } catch (e) {
      logger.debug('[Voice] Territory update erreur : ' + e.message);
    }
  },
};

async function _updateTerritory(guild, channel, channelId) {
  // Compter les membres par clan dans le salon
  const clanCounts = new Map();
  for (const [, member] of channel.members) {
    if (member.user.bot) continue;
    const clan = await ClanRepository.findByMember(member.id).catch(() => null);
    if (!clan) continue;
    const clanKey = clan._id.toString();
    clanCounts.set(clanKey, { clan, count: (clanCounts.get(clanKey)?.count ?? 0) + 1 });
  }

  if (!clanCounts.size) {
    _voiceTracking.delete(channelId);
    return;
  }

  // Le clan dominant = celui avec le plus de membres
  // BUG FIX: en cas d'égalité (tie), on conserve le clan déjà dominant plutôt que d'en choisir un arbitrairement
  const prev = _voiceTracking.get(channelId);
  let dominant = null;
  let maxCount = 0;
  for (const [key, data] of clanCounts) {
    if (data.count > maxCount) {
      maxCount = data.count;
      dominant = data.clan;
    } else if (data.count === maxCount && prev && key === prev.clanId) {
      // En cas d'égalité, favoriser le clan déjà en place
      dominant = data.clan;
    }
  }
  if (!dominant) return;

  const now = Date.now();

  if (prev && prev.clanId === dominant._id.toString()) {
    // Même clan — le crédit de minutes est assuré par le cron (1/min), pas ici.
  } else {
    // Nouveau clan dominant — capture !
    const previousTerritory = await VoiceTerritory.findOne({ channelId });
    const wasCaptured = previousTerritory && previousTerritory.clanId !== dominant._id.toString();

    _voiceTracking.set(channelId, { clanId: dominant._id.toString(), startTs: now });

    await VoiceTerritory.findOneAndUpdate(
      { channelId },
      { clanId: dominant._id.toString(), clanName: dominant.name, clanTag: dominant.tag, capturedAt: new Date() },
      { upsert: true }
    );

    if (wasCaptured) {
      logger.info('[Voice] 🏴 Territoire capturé par [' + dominant.tag + '] dans ' + channelId);
      try {
        require('../services/NexusBus').publish('territory.captured', {
          guildId: guild.id, clanIds: [dominant._id.toString()], channelId,
          data: { tag: dominant.tag, name: dominant.name, clanName: dominant.name },
        });
        // Le salon appartient à son créateur : on annonce la capture dans le salon gaming
        const gamingId = config.channels?.gaming;
        const gaming = gamingId ? await guild.channels.fetch(gamingId).catch(() => null) : null;
        if (gaming?.isTextBased()) {
          const { EmbedBuilder } = require('discord.js');
          await gaming.send({ embeds: [new EmbedBuilder()
            .setColor(0x8E44AD)
            .setTitle('🏴 Territoire capturé !')
            .setDescription(`Le clan **[${dominant.tag}] ${dominant.name}** prend le contrôle d'un territoire vocal.`)
            .setTimestamp()] }).catch(() => {});
        }
      } catch {}
    }
  }
}
