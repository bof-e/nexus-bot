const { PermissionFlagsBits, ChannelType } = require('discord.js');
const ClanRepository      = require('../database/ClanRepository');
const VoiceTerritory      = require('../database/models/VoiceTerritory');
const VoiceTrackerService = require('../services/VoiceTrackerService');
const config              = require('../../config');
const logger              = require('../utils/logger');

// Map des salons temporaires : channelId → { ownerId, clanId? }
const tempChannels = new Map();

// Annonce proactive des clans en vocal (fonction 'vocal_proactif')
const _clanVoiceCache = new Map();      // discordId -> { clanId, at } (TTL 10 min)
const _clanMetaCache = new Map();       // clanId -> { clan: { _id, name, tag }, at } (TTL 10 min)
const _clanVoiceAnnounced = new Map();  // channelId -> timestamp (cooldown 2 h)
const CLAN_VOICE_MIN = 3;               // membres du même clan requis
const CLAN_VOICE_CD = 2 * 3600_000;

// Suivi du temps vocal par clan : channelId → { clanId, startTs, memberCount }
const _voiceTracking = new Map();

// Bonus XP de clan par minute de contrôle territorial
const TERRITORY_XP_PER_MIN = 2;
// Un territoire exige au moins 2 membres du clan dominant dans le salon :
// un clan solo ne peut pas "tenir" un territoire tout seul.
const TERRITORY_MIN_MEMBERS = 2;

module.exports = {
  name: 'voiceStateUpdate',
  // Exposé pour le cron de crédit territorial (1/min) — channelId → { clanId, startTs }
  territoryTracking: _voiceTracking,
  territoryXpPerMin: TERRITORY_XP_PER_MIN,
  /** Retrouve les salons créés par le hub après un redémarrage. */
  async restoreTemporaryChannels(client) {
    const hubId = config.channels.voiceHub;
    if (!hubId) return 0;
    const hub = await client.channels.fetch(hubId).catch(() => null);
    if (!hub?.guild || !hub.parentId) return 0;
    let restored = 0;
    for (const channel of hub.guild.channels.cache.values()) {
      if (channel.id === hub.id || channel.parentId !== hub.parentId || channel.type !== ChannelType.GuildVoice) continue;
      // Les salons du hub ont le format et la limite créés ci-dessus ; cette
      // signature évite d'adopter un salon permanent de la même catégorie.
      if (channel.userLimit !== 10 || !/^(🎮 |\[[^\]]+\] )/u.test(channel.name)) continue;
      tempChannels.set(channel.id, { ownerId: null, clanId: null });
      restored++;
      if (channel.members.size === 0) {
        await channel.delete('Nettoyage salon temporaire orphelin après redémarrage').catch(() => {});
        tempChannels.delete(channel.id);
      }
    }
    if (restored) logger.info(`[Voice] ${restored} salon(s) temporaire(s) restauré(s)`);
    return restored;
  },
  async execute(oldState, newState, client) {
    // Suivi vocal (métadonnées) — EN PREMIER, avant le `return` anticipé plus bas.
    try {
      await VoiceTrackerService.onVoiceStateUpdate(oldState, newState);
    } catch (e) {
      logger.warn('[Voice] VoiceTracker erreur : ' + e.message);
    }

    const guild = newState.guild || oldState.guild;

    // Bus : faits vocaux (observationnels — jamais pour les membres en opt-out)
    try {
      const member = newState.member || oldState.member;
      if (guild?.id && member && !member.user?.bot && !VoiceTrackerService.isOptedOut(member.id)) {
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
        const parentChannel = newState.channel?.parent;
        const parent = parentChannel?.id ?? null;
        const clan   = await ClanRepository.findByMember(member.id).catch(() => null);
        const name   = clan ? `[${clan.tag}] ${member.displayName}` : `🎮 ${member.displayName}`;

        // Hérite de la confidentialité de la catégorie parente (ne force pas @everyone Connect)
        const overwrites = [];
        if (parentChannel?.permissionOverwrites?.cache?.size) {
          for (const ow of parentChannel.permissionOverwrites.cache.values()) {
            overwrites.push({ id: ow.id, allow: ow.allow.bitfield, deny: ow.deny.bitfield, type: ow.type });
          }
        }
        overwrites.push({
          id: member.id,
          allow: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.MuteMembers],
        });

        const tempChannel = await guild.channels.create({
          name,
          type: ChannelType.GuildVoice,
          parent,
          permissionOverwrites: overwrites,
          userLimit: 10,
        });

        tempChannels.set(tempChannel.id, { ownerId: member.id, clanId: clan?._id?.toString() ?? null });
        try {
          await member.voice.setChannel(tempChannel);
        } catch (moveError) {
          tempChannels.delete(tempChannel.id);
          await tempChannel.delete('Créateur parti avant le déplacement').catch(() => {});
          throw moveError;
        }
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

    // ── 3. Annonce proactive des clans en vocal (vocal_proactif) ──────────
    if (oldState.channelId !== newState.channelId) {
      try {
        await _maybeAnnounceClanVoice(guild, newState.channelId || oldState.channelId);
      } catch (e) {
        logger.debug('[Voice] vocal_proactif : ' + e.message);
      }
    }

    // ── 4. Capture de territoire — suivi du clan dominant ─────────────────
    // Le territoire s'applique à TOUS les salons vocaux du serveur (pas
    // seulement les temporaires) : un clan doit rassembler ≥ 2 membres
    // dans un même salon pour le contrôler.
    const channelId = newState.channelId || oldState.channelId;
    const channel   = newState.channel || oldState.channel;
    if (!channel || channel.type !== ChannelType.GuildVoice) return;

    try {
      await _updateTerritory(guild, channel, channelId);
    } catch (e) {
      logger.debug('[Voice] Territory update erreur : ' + e.message);
    }
  },

  /**
   * Reconstruit le suivi territorial après un redémarrage : les sessions
   * actives n'existent qu'en mémoire, sans ça le crédit de clan s'arrête
   * jusqu'au prochain voiceStateUpdate.
   */
  async rebuildTerritoryTracking(client) {
    let rebuilt = 0;
    for (const guild of client.guilds.cache.values()) {
      for (const channel of guild.channels.cache.values()) {
        if (channel.type !== ChannelType.GuildVoice || channel.members.size === 0) continue;
        try {
          await _updateTerritory(guild, channel, channel.id);
          rebuilt++;
        } catch {}
      }
    }
    if (rebuilt) logger.info(`[Voice] Territoire : ${rebuilt} salon(aux) rescanné(s) après redémarrage`);
    return rebuilt;
  },
};

/** Clan d'un membre + métadonnées clan, avec cache 10 min (évite N requêtes par mute/unmute). */
async function _memberClanId(discordId) {
  const hit = _clanVoiceCache.get(discordId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.clanId;
  const clan = await ClanRepository.findByMember(discordId).catch(() => null);
  const clanId = clan?._id?.toString() || null;
  _clanVoiceCache.set(discordId, { clanId, at: Date.now() });
  if (clan) _clanMetaCache.set(clanId, { clan: { _id: clan._id, name: clan.name, tag: clan.tag }, at: Date.now() });
  return clanId;
}

async function _clanMeta(clanId) {
  const hit = _clanMetaCache.get(clanId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.clan;
  const clan = await ClanRepository.findById(clanId).select('name tag').lean().catch(() => null);
  if (clan) _clanMetaCache.set(clanId, { clan, at: Date.now() });
  return clan;
}

/**
 * Si ≥ CLAN_VOICE_MIN membres du même clan sont réunis dans un salon vocal,
 * Nexus l'annonce une fois par salon toutes les 2 h (fonction vocal_proactif).
 */
async function _maybeAnnounceClanVoice(guild, channelId) {
  if (!guild?.id || !channelId) return;
  const Features = require('../services/ai/Features');
  if (!(await Features.isEnabled('vocal_proactif'))) return;

  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.type !== ChannelType.GuildVoice || channel.members.size < CLAN_VOICE_MIN) return;
  if (Date.now() - (_clanVoiceAnnounced.get(channelId) || 0) < CLAN_VOICE_CD) return;

  const counts = new Map(); // clanId -> nb membres
  for (const [, m] of channel.members) {
    if (m.user?.bot) continue;
    const clanId = await _memberClanId(m.id);
    if (clanId) counts.set(clanId, (counts.get(clanId) || 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] < CLAN_VOICE_MIN) return;

  const clan = await ClanRepository.findById(top[0]).catch(() => null);
  if (!clan) return;
  _clanVoiceAnnounced.set(channelId, Date.now());

  const UserRepository = require('../database/UserRepository');
  const targetId = await UserRepository.getSetting('clans_channel_id') || config.channels.gaming;
  const target = targetId ? await guild.channels.fetch(targetId).catch(() => null) : null;
  if (!target?.isTextBased()) return;

  const { EmbedBuilder } = require('discord.js');
  await target.send({
    embeds: [new EmbedBuilder()
      .setColor(0x9B59B6)
      .setTitle('🎙️ Clan rassemblé en vocal')
      .setDescription(`Le clan **[${clan.tag}] ${clan.name}** est réuni dans <#${channelId}> — ${top[1]} membres connectés.`)
      .setTimestamp()],
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

async function _updateTerritory(guild, channel, channelId) {
  // Compter les membres par clan dans le salon
  const clanCounts = new Map();
  for (const [, member] of channel.members) {
    if (member.user.bot) continue;
    const clanId = await _memberClanId(member.id);
    if (!clanId) continue;
    const current = clanCounts.get(clanId);
    if (current) current.count++;
    else {
      const clan = await _clanMeta(clanId);
      if (clan) clanCounts.set(clanId, { clan, count: 1 });
    }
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
  if (!dominant || maxCount < TERRITORY_MIN_MEMBERS) {
    // Pas de clan majoritaire suffisant : le salon n'est pas un territoire.
    _voiceTracking.delete(channelId);
    return;
  }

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
          data: { tag: dominant.tag, oldTag: previousTerritory?.clanTag || null, name: dominant.name, clanName: dominant.name },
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
