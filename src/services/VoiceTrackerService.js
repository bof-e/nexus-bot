const { PermissionFlagsBits, ChannelType } = require('discord.js');
const VoiceSession = require('../database/models/VoiceSession');
const VoicePair   = require('../database/models/VoicePair');
const User        = require('../database/models/User');
const config      = require('../../config');
const logger      = require('../utils/logger');

// Sessions en cours : userId -> { channelId, guildId, joinedAt, approxStart, streamed }
const live = new Map();

// discordId ayant désactivé le suivi (chargé au démarrage, tenu à jour par /vocal)
const optOut = new Set();

const HISTORY_MS = () => Number(config.ai.voiceHistoryDays || 30) * 86_400_000;

function isUntracked(guild, channelId) {
  return !channelId || channelId === config.channels.voiceHub || channelId === guild.afkChannelId;
}

async function onLeave(guild, userId, channelId) {
  const s = live.get(userId);
  if (!s || s.channelId !== channelId) return;
  live.delete(userId);
  const now = Date.now();
  try {
    await VoiceSession.create({
      guildId: guild.id, discordId: userId, channelId,
      joinedAt: s.joinedAt, leftAt: now,
      durationSec: Math.max(0, Math.round((now - s.joinedAt) / 1000)),
      approxStart: s.approxStart, streamed: s.streamed,
      expiresAt: new Date(now + HISTORY_MS()),
    });
  } catch (e) {
    logger.warn(`[VoiceTracker] VoiceSession : ${e.message}`);
  }

  // Duos : chaque paire est créditée une seule fois, au premier départ.
  for (const [otherId, o] of live) {
    if (o.channelId !== channelId || o.guildId !== guild.id) continue;
    const seconds = Math.round((now - Math.max(s.joinedAt, o.joinedAt)) / 1000);
    if (seconds <= 0) continue;
    const [userA, userB] = [userId, otherId].sort();
    try {
      await VoicePair.updateOne(
        { guildId: guild.id, userA, userB },
        { $inc: { secondsTogether: seconds }, $set: { lastTogetherAt: new Date(now) } },
        { upsert: true }
      );
    } catch (e) {
      logger.warn(`[VoiceTracker] VoicePair : ${e.message}`);
    }
  }
}

/**
 * Point d'entrée — appelé EN PREMIER dans voiceStateUpdate.execute,
 * avant le `return` anticipé du fichier, dans un try/catch.
 */
async function onVoiceStateUpdate(oldState, newState) {
  const userId = newState.id || oldState.id;
  const user = (newState.member ?? oldState.member)?.user;
  if (!userId || user?.bot || optOut.has(userId)) return;

  const guild = newState.guild || oldState.guild;
  const from = isUntracked(guild, oldState.channelId) ? null : oldState.channelId;
  const to   = isUntracked(guild, newState.channelId) ? null : newState.channelId;

  if (from === to) {
    // Changement d'état seul (muet, sourd, caméra) : rien à enregistrer,
    // l'état est lu en direct ; seule exception : streamed passe à vrai.
    const s = live.get(userId);
    if (s && newState.streaming) s.streamed = true;
    return;
  }
  if (from) await onLeave(guild, userId, from);
  if (to) {
    live.set(userId, {
      channelId: to, guildId: guild.id,
      joinedAt: Date.now(), approxStart: false,
      streamed: !!newState.streaming,
    });
  }
}

/** Amorce le suivi au démarrage : une session par membre déjà en vocal. */
async function bootstrap(client) {
  try {
    const optedOut = await User.find({ voiceTrackingOptOut: true }).select('discordId').lean();
    for (const u of optedOut) optOut.add(u.discordId);
  } catch (e) {
    logger.warn(`[VoiceTracker] Chargement opt-out : ${e.message}`);
  }

  for (const guild of client.guilds.cache.values()) {
    for (const [, voiceState] of guild.voiceStates.cache) {
      const userId = voiceState.id;
      const user = voiceState.member?.user;
      if (!voiceState.channelId || user?.bot || optOut.has(userId)) continue;
      if (isUntracked(guild, voiceState.channelId)) continue;
      live.set(userId, {
        channelId: voiceState.channelId, guildId: guild.id,
        joinedAt: Date.now(), approxStart: true,
        streamed: !!voiceState.streaming,
      });
    }
  }
  logger.info(`[VoiceTracker] ${live.size} session(s) vocale(s) amorçée(s)`);
}

/** Active/désactive le suivi pour un membre (appelé par /vocal confidentialite). */
async function setOptOut(discordId, value) {
  if (value) {
    optOut.add(discordId);
    // Retire immédiatement toute session en cours : sinon de nouveaux
    // VoicePair continueraient de se créer avec ce membre.
    const s = live.get(discordId);
    if (s) {
      live.delete(discordId);
      // Clôturer la session en base sans créditer de duo
      const now = Date.now();
      VoiceSession.create({
        guildId: s.guildId, discordId, channelId: s.channelId,
        joinedAt: s.joinedAt, leftAt: now,
        durationSec: Math.max(0, Math.round((now - s.joinedAt) / 1000)),
        approxStart: s.approxStart, streamed: s.streamed,
        expiresAt: new Date(now + HISTORY_MS()),
      }).catch(() => {});
    }
  } else {
    optOut.delete(discordId);
  }
}

/** Ferme les sessions mémorisées avant l'arrêt du processus. */
async function shutdown() {
  const sessions = [...live.entries()];
  live.clear();
  const now = Date.now();
  if (!sessions.length) return 0;
  const rows = sessions.map(([discordId, s]) => ({
    guildId: s.guildId, discordId, channelId: s.channelId,
    joinedAt: s.joinedAt, leftAt: now,
    durationSec: Math.max(0, Math.round((now - s.joinedAt) / 1000)),
    approxStart: s.approxStart, streamed: s.streamed,
    expiresAt: new Date(now + HISTORY_MS()),
  }));
  try {
    await VoiceSession.insertMany(rows, { ordered: false });
    return rows.length;
  } catch (e) {
    logger.warn(`[VoiceTracker] Fermeture sessions : ${e.message}`);
    return 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Lecture des données pour l'outil getVoiceInfo et la commande /vocal
// ─────────────────────────────────────────────────────────────────────────────

function fmtDuration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, '0')}`;
}

function displayName(guild, id) {
  return guild?.members?.cache?.get(id)?.displayName
      || guild?.members?.cache?.get(id)?.user?.username
      || `<@${id}>`;
}

function memberGame(member) {
  return member?.presence?.activities?.find(a => a.type === 0)?.name || null;
}

/** Membres du salon visibles par le demandeur, hors opt-out (comptés à part). */
function visibleVoiceMembers(guild, channel, requester) {
  if (!channel || channel.type !== ChannelType.GuildVoice) return null;
  if (!channel.permissionsFor(requester)?.has(PermissionFlagsBits.ViewChannel)) return null;
  const shown = [];
  let hidden = 0;
  for (const [, m] of channel.members) {
    if (m.user.bot) continue;
    if (optOut.has(m.id)) { hidden++; continue; }
    const s = live.get(m.id);
    shown.push({
      name: m.displayName || m.user.username,
      since: s ? fmtDuration(Date.now() - s.joinedAt) : '?',
      game: memberGame(m),
      flags: [
        m.voice?.selfMute || m.voice?.serverMute ? 'muet' : null,
        m.voice?.selfDeaf || m.voice?.serverDeaf ? 'sourd' : null,
        m.voice?.streaming ? 'stream' : null,
        m.voice?.selfVideo ? 'cam' : null,
      ].filter(Boolean).join('/'),
    });
  }
  return { channel, shown, hidden };
}

async function getVoiceInfo(mode, args = {}, ctx = {}) {
  const { guild, member: requester, discordId } = ctx;
  if (!guild) return 'Serveur indisponible.';

  if (mode === 'now') {
    const lines = [];
    for (const channel of guild.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildVoice || !channel.members.size) continue;
      const v = visibleVoiceMembers(guild, channel, requester);
      if (!v) continue;
      const parts = v.shown.map(m => {
        let s = `• ${m.name} (${m.since})`;
        if (m.game) s += ` — ${m.game}`;
        if (m.flags) s += ` [${m.flags}]`;
        return s;
      });
      if (v.hidden) parts.push(`• +${v.hidden} membre(s) non suivi(s)`);
      lines.push(`**${channel.name}** :\n${parts.join('\n')}`);
    }
    return lines.length ? lines.join('\n\n') : 'Personne en vocal actuellement.';
  }

  const targetId = args.userId || discordId;

  if (mode === 'user') {
    // Un membre désinscrit du suivi n'apparaît jamais, même pas en dernier recours
    if (targetId !== discordId && optOut.has(targetId)) {
      return `${displayName(guild, targetId)} a désactivé le suivi vocal — aucune donnée à afficher.`;
    }
    const vs = guild.voiceStates.cache.get(targetId);
    if (vs?.channelId && !isUntracked(guild, vs.channelId)) {
      const v = visibleVoiceMembers(guild, vs.channel, requester);
      if (v) {
        const s = live.get(targetId);
        return `**${displayName(guild, targetId)}** est dans **${vs.channel.name}** depuis ${s ? fmtDuration(Date.now() - s.joinedAt) : '?'} avec : ${v.shown.map(m => m.name).join(', ') || 'personne'}.`;
      }
    }
    const last = await VoiceSession.findOne({ guildId: guild.id, discordId: targetId })
      .sort({ leftAt: -1 }).lean();
    if (!last) return `${displayName(guild, targetId)} n'a jamais été en vocal (période conservée).`;
    // Ne pas révéler la dernière session si le salon n'est pas visible du demandeur
    const lastChannel = guild.channels.cache.get(last.channelId);
    if (lastChannel && !lastChannel.permissionsFor(requester)?.has(PermissionFlagsBits.ViewChannel)) {
      return `Dernière session de **${displayName(guild, targetId)}** : ${fmtDuration(last.durationSec * 1000)} (salon privé).`;
    }
    return `Dernière session de **${displayName(guild, targetId)}** : ${fmtDuration(last.durationSec * 1000)} dans <#${last.channelId}> il y a ${fmtDuration(Date.now() - last.leftAt)}.`;
  }

  if (mode === 'duos') {
    if (targetId !== discordId && !requester?.permissions?.has(PermissionFlagsBits.ManageMessages)) {
      return 'Tu ne peux consulter que tes propres duos vocaux.';
    }
    const limit = Math.min(Number(args.limit) || 5, 10);
    const pairs = await VoicePair.find({
      guildId: guild.id,
      $or: [{ userA: targetId }, { userB: targetId }],
    }).sort({ secondsTogether: -1 }).limit(limit * 3).lean();
    // Ne pas exposer les duos d'un membre désinscrit (son historique a été purgé)
    const filtered = targetId !== discordId && optOut.has(targetId) ? [] : pairs;
    const visible = filtered.filter(p => {
      const other = p.userA === targetId ? p.userB : p.userA;
      return !optOut.has(other); // un tiers désinscrit n'apparaît pas dans les classements
    }).slice(0, limit);
    if (!visible.length) return `${displayName(guild, targetId)} n'a pas de duo enregistré.`;
    const lines = visible.map(p => {
      const other = p.userA === targetId ? p.userB : p.userA;
      return `• **${displayName(guild, other)}** — ${fmtDuration(p.secondsTogether * 1000)}`;
    });
    return `Top duos de **${displayName(guild, targetId)}** :\n${lines.join('\n')}`;
  }

  if (mode === 'stats') {
    const days = Math.min(Number(args.days) || 7, Number(config.ai.voiceHistoryDays || 30));
    const since = Date.now() - days * 86_400_000;
    const sessions = await VoiceSession.find({ guildId: guild.id, leftAt: { $gte: since } })
      .select('discordId durationSec joinedAt channelId').lean();
    // Ne compter que les sessions dans des salons visibles par le demandeur,
    // et exclure les membres désinscrits du suivi
    const visibleChannels = new Set(
      guild.channels.cache.filter(c => c.permissionsFor(requester)?.has(PermissionFlagsBits.ViewChannel)).map(c => c.id)
    );
    const filtered = sessions.filter(s => visibleChannels.has(s.channelId) && !optOut.has(s.discordId));
    if (!filtered.length) return `Aucune session vocale sur les ${days} derniers jours.`;

    const byUser = new Map();
    const byHour = new Map();
    let totalSec = 0;
    for (const s of filtered) {
      totalSec += s.durationSec;
      byUser.set(s.discordId, (byUser.get(s.discordId) || 0) + s.durationSec);
      // Heure de Pointe en heure de Cotonou (UTC+1, pas l'heure du serveur)
      const h = Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Porto-Novo', hour: 'numeric', hour12: false }).format(new Date(s.joinedAt))) % 24;
      byHour.set(h, (byHour.get(h) || 0) + s.durationSec);
    }
    const top = [...byUser.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([id, sec]) => `• ${displayName(guild, id)} — ${fmtDuration(sec * 1000)}`);
    const peak = [...byHour.entries()].sort((a, b) => b[1] - a[1])[0];
    return `**${days} derniers jours** — ${fmtDuration(totalSec * 1000)} de vocal au total\n`
      + `Heure de pointe : **${peak ? String(peak[0]).padStart(2, '0') + 'h' : '?'}**\n`
      + `Les plus présents :\n${top.join('\n')}`;
  }

  return 'Mode inconnu. Utilise now, user, duos ou stats.';
}

/** Résumé compact pour /vocal qui (sans IA). */
async function nowSummary(guild, requester) {
  return getVoiceInfo('now', {}, { guild, member: requester });
}

module.exports = {
  onVoiceStateUpdate,
  bootstrap,
  shutdown,
  setOptOut,
  isOptedOut: (id) => optOut.has(id),
  getVoiceInfo,
  nowSummary,
  _live: live,
};
