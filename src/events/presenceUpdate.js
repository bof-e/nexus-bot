const { EmbedBuilder } = require('discord.js');
const UserRepository = require('../database/UserRepository');
const GameRepository = require('../database/GameRepository');
const MissionRepository = require('../database/MissionRepository');
const XPService = require('../services/XPService');
const GameSessionService = require('../services/GameSessionService');
const randomResponses = require('../utils/randomResponses');
const { portoNovoHour } = require('../utils/dateTime');
const config = require('../../config');
const logger = require('../utils/logger');

// FIX DOUBLON : le bot dans N serveurs déclenche N fois presenceUpdate pour le même user.
// On mémorise les actions récentes (userId + action + jeu) pendant 10s pour dédupliquer.
const _recentEvents = new Map();
function _isDuplicate(key) {
  const now = Date.now();
  if (_recentEvents.has(key) && now - _recentEvents.get(key) < 10000) return true;
  _recentEvents.set(key, now);
  for (const [k, t] of _recentEvents) {
    if (now - t > 30000) _recentEvents.delete(k);
  }
  return false;
}

const GAME_COLORS = {
  'Genshin Impact':  0x4A90D9,
  'Warframe':        0x4AC3D9,
  'Wuthering Waves': 0x6B4AD9,
};
const DEFAULT_COLOR = 0x534AB7;

// Regroupement des annonces de jeu : au-delà de 3 messages par (jeu, type)
// sur une fenêtre de 10 min, on n'envoie plus d'embed unitaire mais un
// seul récap groupé — sinon un jeu populaire noie le salon.
const _gameFeed = new Map(); // `${guildId}:${kind}:${game}` -> { start, count, grouped }
const GAME_FEED_WINDOW = 10 * 60_000;
const GAME_FEED_MAX    = 3;

async function _announceGame(channel, kind, game, embed) {
  if (!channel?.isTextBased()) return;
  const key = `${channel.guildId || 'g'}:${kind}:${game}`;
  const now = Date.now();
  let s = _gameFeed.get(key);
  if (!s || now - s.start > GAME_FEED_WINDOW) {
    s = { start: now, count: 0, grouped: false };
    _gameFeed.set(key, s);
  }
  s.count++;
  if (s.count <= GAME_FEED_MAX) {
    await channel.send({ embeds: [embed] }).catch(() => {});
  } else if (!s.grouped) {
    s.grouped = true;
    const verb = kind === 'start' ? 'arrivée(s)' : kind === 'stop' ? 'départ(s)' : 'changement(s)';
    await channel.send({ embeds: [new EmbedBuilder()
      .setColor(0x778899)
      .setDescription(`📣 **${game}** : activité intense — les ${s.count - GAME_FEED_MAX} ${verb} suivante(s) seront regroupées ici.`)
      .setTimestamp()] }).catch(() => {});
  }
  // Élagage ponctuel des fenêtres expirées
  if (_gameFeed.size > 200) {
    for (const [k, v] of _gameFeed) if (now - v.start > GAME_FEED_WINDOW * 6) _gameFeed.delete(k);
  }
}

module.exports = {
  name: 'presenceUpdate',
  async execute(oldPresence, newPresence, client) {
    const user = newPresence?.user || oldPresence?.user;
    if (!user || user.bot) return;

    const oldGame = oldPresence?.activities?.find(a => a.type === 0);
    const newGame = newPresence?.activities?.find(a => a.type === 0);

    const isStart  = !oldGame && newGame;
    const isStop   = oldGame && !newGame;
    const isSwitch = oldGame && newGame && oldGame.name !== newGame.name;
    if (!isStart && !isStop && !isSwitch) return;

    const notificationsEnabled = (await UserRepository.getSettingCached('notifications_enabled')) !== '0';
    const channelId = config.channels.gaming;

    // Fetch du canal uniquement si les notifications sont activées
    let channel = null;
    if (notificationsEnabled && channelId) {
      channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) {
        logger.warn('[Presence] Canal GCHANNEL_ID introuvable');
        channel = null;
      }
    }

    const guild = newPresence?.guild || oldPresence?.guild;

    try {
      if (isStart) {
        if (_isDuplicate(`${user.id}:start:${newGame.name}`)) return;

        await UserRepository.findOrCreate(user.id, user.username);
        const started = await GameRepository.startSession(user.id, newGame.name);
        // Session déjà ouverte pour ce jeu (reconnexion/redémarrage) :
        // pas de nouvelle annonce ni de doublon en base.
        if (started.resumed) return;
        // D'éventuelles sessions restées ouvertes sur un autre jeu ont été
        // clôturées par startSession : créditer leur XP une seule fois.
        for (const closed of started.closed || []) {
          await GameSessionService.creditSession(closed.session, { guild, username: user.username });
        }
        try { require('../services/NexusBus').publish('game.started', { guildId: guild?.id || null, actors: [user.id], data: { game: newGame.name } }); } catch {}

        const description = randomResponses.get('startPlaying', newGame.name, {
          user: user.username,
          game: newGame.name,
          hourLocal: portoNovoHour(),
        });

        const embed = new EmbedBuilder()
          .setColor(GAME_COLORS[newGame.name] ?? DEFAULT_COLOR)
          .setDescription(description)
          .setThumbnail(user.displayAvatarURL({ size: 64 }))
          .setTimestamp();

        if (notificationsEnabled) await _announceGame(channel, 'start', newGame.name, embed);

      } else if (isStop) {
        if (_isDuplicate(`${user.id}:stop:${oldGame.name}`)) return;

        const closeResult = await _closeSession(user, oldGame.name, guild, channel, notificationsEnabled);
        if (closeResult.duration == null) return;
        const durationStr = _formatDuration(closeResult.duration);

        const description = randomResponses.get('stopPlaying', null, {
          user: user.username,
          game: oldGame.name,
          duration: durationStr,
          durationSec: closeResult.duration,
        });

        const embed = new EmbedBuilder()
          .setColor(0x888780)
          .setDescription(description)
          .setThumbnail(user.displayAvatarURL({ size: 64 }))
          .setTimestamp();

        if (notificationsEnabled) await _announceGame(channel, 'stop', oldGame.name, embed);

      } else if (isSwitch) {
        if (_isDuplicate(`${user.id}:switch:${oldGame.name}:${newGame.name}`)) return;

        await _closeSession(user, oldGame.name, guild, channel, notificationsEnabled);
        const started = await GameRepository.startSession(user.id, newGame.name);
        for (const closed of started.closed || []) {
          await GameSessionService.creditSession(closed.session, { guild, username: user.username });
        }
        try {
          require('../services/NexusBus').publish('game.started', { guildId: guild?.id || null, actors: [user.id], data: { game: newGame.name } });
        } catch {}

        const description = randomResponses.get('switchGame', null, {
          user: user.username,
          old: oldGame.name,
          new: newGame.name,
        });

        const embed = new EmbedBuilder()
          .setColor(GAME_COLORS[newGame.name] ?? DEFAULT_COLOR)
          .setDescription(description)
          .setThumbnail(user.displayAvatarURL({ size: 64 }))
          .setTimestamp();

        if (notificationsEnabled) await _announceGame(channel, 'switch', newGame.name, embed);
      }
    } catch (e) {
      logger.error(`[Presence] Erreur : ${e.message}`);
    }
  },
};

async function _closeSession(user, gameName, guild, channel, notificationsEnabled) {
  const result = await GameRepository.endSession(user.id, gameName);
  if (!result) {
    logger.debug(`[Presence] Aucune session ouverte pour ${user.username} / ${gameName}`);
    return { duration: null };
  }

  const { duration, session } = result;
  try { require('../services/NexusBus').publish('game.stopped', { guildId: guild?.id || null, actors: [user.id], data: { game: gameName, duration } }); } catch {}

  await GameSessionService.creditSession(session, { guild, username: user.username });

  const userStats = await GameRepository.getUserGameStats(user.id);
  const totalAllGames = Object.values(userStats).reduce((sum, sec) => sum + (sec || 0), 0);
  const newBadges = await XPService.checkGameBadges(user.id, totalAllGames);
  if (notificationsEnabled && channel) {
    for (const badge of newBadges) {
      const badgeEmbed = new EmbedBuilder()
        .setColor(0xEF9F27)
        .setDescription(`🏅 **${user.username}** a débloqué le badge **${badge.emoji} ${badge.name}** ! *${badge.desc}*`)
        .setThumbnail(user.displayAvatarURL({ size: 64 }))
        .setTimestamp();
      await channel.send({ embeds: [badgeEmbed] }).catch(err => logger.warn('[Presence] Envoi badge impossible : ' + err.message));
    }
  }
  return { duration };
}

// Les level-up et badges XP sont annoncés par l'Announcer via le bus
// (level.up / badge.awarded publiés par XPService.addXP). Ici il ne reste
// que les badges de temps de jeu, annoncés dans le bloc dédié.

function _formatDuration(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
