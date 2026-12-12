/**
 * Announcer — voix unique des reconnaissances (niveau, badge, mission).
 * Fusionne les faits d'un même membre sur 60 s, un message / membre / 10 min.
 * Remplace l'annonce de niveau de presenceUpdate.
 */
const { EmbedBuilder } = require('discord.js');
const NexusBus = require('./NexusBus');
const UserRepository = require('../database/UserRepository');
const config = require('../../config');
const logger = require('../utils/logger');

const COALESCE_MS = 60_000;    // fusion des faits sur 60 s
const MIN_INTERVAL_MS = 10 * 60_000; // 1 message / membre / 10 min
const MAX_FACTS = 5;

// discordId → { facts:[], timer, lastSentAt }
const pending = new Map();
let client = null;

function factText(evt) {
  const d = evt.data || {};
  switch (evt.type) {
    case 'level.up':
      return `⬆️ **Niveau ${d.level}** atteint — rang ${d.rank || ''}`.trim();
    case 'badge.awarded': {
      const b = d.badge || {};
      const label = b.name || b.emoji || '???';
      const shown = b.emoji && !label.startsWith(b.emoji) ? `${b.emoji} ${label}` : label;
      if (d.secret || b.shadow) return `🏅 Badge secret débloqué : **${shown}** — le badge que tu ne savais pas chercher`;
      return `🏅 Badge débloqué : **${shown}**`;
    }
    case 'mission.completed': {
      const m = d.mission || {};
      return `🎯 Mission **${m.name || m.key || 'terminée'}** accomplie !`;
    }
    default:
      return null;
  }
}

function scheduleFlush(discordId) {
  const p = pending.get(discordId);
  if (!p || p.timer) return;
  p.timer = setTimeout(() => flush(discordId), COALESCE_MS);
  p.timer.unref?.();
}

async function flush(discordId) {
  const p = pending.get(discordId);
  if (!p) return;
  clearTimeout(p.timer);
  p.timer = null;

  const now = Date.now();
  // Plafond : si dernier envoi < 10 min, on replanifie sans perdre les faits
  if (p.lastSentAt && now - p.lastSentAt < MIN_INTERVAL_MS) {
    p.timer = setTimeout(() => flush(discordId), MIN_INTERVAL_MS - (now - p.lastSentAt));
    p.timer.unref?.();
    return;
  }

  const facts = p.facts.splice(0, MAX_FACTS);
  if (!facts.length) { pending.delete(discordId); return; }
  p.lastSentAt = now;

  try {
    const enabled = (await UserRepository.getSetting('notifications_enabled')) !== '0';
    const channelId = config.channels?.gaming;
    if (!enabled || !channelId || !client) { pending.delete(discordId); return; }
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel) { pending.delete(discordId); return; }

    const lines = facts.map(f => `• ${f}`).join('\n');
    const embed = new EmbedBuilder()
      .setColor(0xEF9F27)
      .setTitle('🎉 Exploit du serveur')
      .setDescription(`<@${discordId}>\n${lines}`)
      .setTimestamp();
    await channel.send({ embeds: [embed], allowedMentions: { users: [discordId] } }).catch(() => {});
  } catch (e) {
    logger.warn(`[Announcer] flush ${discordId} : ${e.message}`);
  }
  // On conserve lastSentAt en mémoire pour garantir la limite 10 min par membre.
  if (p.facts.length) {
    scheduleFlush(discordId);
  } else if (pending.size > 200) {
    for (const [uid, entry] of pending) {
      if (!entry.facts.length && !entry.timer && now - entry.lastSentAt > MIN_INTERVAL_MS * 2) {
        pending.delete(uid);
      }
    }
  }
}

function init(c) {
  if (client) return;
  client = c;
  for (const type of ['level.up', 'badge.awarded', 'mission.completed']) {
    NexusBus.on(type, (evt) => {
      const uid = evt.actors?.[0];
      if (!uid) return;
      const text = factText(evt);
      if (!text) return;
      let p = pending.get(uid);
      if (!p) { p = { facts: [], timer: null, lastSentAt: 0 }; pending.set(uid, p); }
      p.facts.push(text);
      scheduleFlush(uid);
    });
  }
  logger.info('[Announcer] Abonné au bus (level.up, badge.awarded, mission.completed)');
}

module.exports = { init, flush, _pending: pending };
