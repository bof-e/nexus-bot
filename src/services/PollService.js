const PollRepository   = require('../database/PollRepository');
const XPService        = require('./XPService');
const BadgeRepository  = require('../database/BadgeRepository');
const UserRepository   = require('../database/UserRepository');
const embedBuilder     = require('../utils/embedBuilder');
const config           = require('../../config');
const logger           = require('../utils/logger');

/**
 * Logique sondage partagée entre /sond et l'outil IA createPoll.
 * create() envoie le message, enregistre les réactions et le collecteur de votes.
 * Retourne le message Discord envoyé.
 */
class PollService {
  async create({ channel, creator, question, options, durationH = 24, multiple = false }) {
    if (!Array.isArray(options) || options.length < 2 || options.length > 8) {
      return { error: 'options must be 2-8 items' };
    }
    durationH = Math.min(Math.max(Number(durationH) || 24, 1), 168);

    const endTime   = Date.now() + durationH * 3600_000;
    const timeLabel = `Expire dans ${durationH}h — <t:${Math.floor(endTime / 1000)}:R>`;

    const message = await channel.send({
      embeds: [embedBuilder.poll(question, options, timeLabel, multiple)],
    });

    for (let i = 0; i < options.length; i++) {
      await message.react(embedBuilder.numberEmoji(i)).catch(() => {});
    }

    await PollRepository.save(message.id, channel.id, question, options, endTime, multiple);

    // XP pour le créateur
    await XPService.addXP(creator.id, creator.username, config.xp.voteInPoll, channel.guild)
      .catch(e => logger.warn(`[Poll] XP créateur : ${e.message}`));

    // ── Collecteur de votes ──────────────────────────────────────────
    await this._attachCollector(message, { options, endTime, multiple });
    return { message };
  }

  async restoreActive(client) {
    const polls = await PollRepository.getActive();
    let restored = 0;
    for (const poll of polls) {
      try {
        const channel = await client.channels.fetch(poll.channelId).catch(() => null);
        const message = channel?.isTextBased()
          ? await channel.messages.fetch(poll.messageId).catch(() => null)
          : null;
        if (!message) {
          await PollRepository.delete(poll.messageId);
          continue;
        }
        if (await this._attachCollector(message, poll)) restored++;
      } catch (e) {
        logger.warn(`[Poll] Restauration ${poll.messageId} : ${e.message}`);
      }
    }
    if (restored) logger.info(`[Poll] ${restored} sondage(s) actif(s) restauré(s)`);
    return restored;
  }

  async _attachCollector(message, poll) {
    const { options, multiple, endTime } = poll;
    const remaining = endTime - Date.now();
    if (remaining <= 0) return false;

    const xpAwarded = new Set();
    for (let i = 0; i < options.length; i++) {
      const reaction = message.reactions.cache.find(r => r.emoji.name === embedBuilder.numberEmoji(i));
      const users = reaction ? await reaction.users.fetch().catch(() => null) : null;
      users?.forEach(user => { if (!user.bot) xpAwarded.add(user.id); });
    }

    const collector = message.createReactionCollector({
      time: remaining,
      filter: (reaction, user) => !user.bot,
    });

    collector.on('collect', async (reaction, user) => {
      const idx = options.findIndex((_, i) => embedBuilder.numberEmoji(i) === reaction.emoji.name);
      if (idx === -1) return;

      if (!multiple) {
        for (let i = 0; i < options.length; i++) {
          if (i === idx) continue;
          const emoji = embedBuilder.numberEmoji(i);
          const otherReaction = message.reactions.cache.find(r => r.emoji.name === emoji);
          if (otherReaction?.users.cache.has(user.id)) {
            await otherReaction.users.remove(user.id).catch(() => {});
          }
        }
      }

      if (xpAwarded.has(user.id)) return;
      xpAwarded.add(user.id);

      await UserRepository.findOrCreate(user.id, user.username);
      await XPService.addXP(user.id, user.username, config.xp.voteInPoll, message.guild);

      const dbUser    = await UserRepository.incrementVoteCount(user.id);
      const voteCount = dbUser?.voteCount || 0;
      if (voteCount >= 10) await BadgeRepository.award(user.id, 'voter');
      if (voteCount >= 50) await BadgeRepository.award(user.id, 'democrat');
    });

    return true;
  }
}

module.exports = new PollService();
