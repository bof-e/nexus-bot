const cron = require('node-cron');
const MissionRepository = require('../database/MissionRepository');
const LFGRepository          = require('../database/LFGRepository');
const EmojiStockRepository   = require('../database/EmojiStockRepository');
const ContractRepository     = require('../database/ContractRepository');
const Clan                   = require('../database/models/Clan');
const CooldownManager        = require('./CooldownManager');
const RSSService = require('./RSSService');
const GameRepository = require('../database/GameRepository');
const UserRepository = require('../database/UserRepository');
const PollRepository = require('../database/PollRepository');
const ReminderRepository = require('../database/ReminderRepository');
const embedBuilder = require('../utils/embedBuilder');
const config = require('../../config');
const logger = require('../utils/logger');
const Giveaway = require('../database/models/Giveaway');
const UserReminder = require('../database/models/UserReminder');
const MemoryService = require('./MemoryService');

class CronService {
  start(client) {
    // Récap toutes les 6h
    cron.schedule('0 */6 * * *', () => this._sendRecap(client, 6));

    // Rappels toutes les 6h (si activés)
    cron.schedule('0 */6 * * *', () => this._sendReminder(client));

    // Top jeux quotidien à minuit
    cron.schedule('0 0 * * *', () => this._sendTopGames(client));

    // Vérification RSS toutes les heures
    cron.schedule('0 * * * *', async () => {
      const rssEnabled = (await UserRepository.getSetting('rss_enabled')) !== '0';
      if (rssEnabled) RSSService.checkAll(client);
    });

    // Nettoyage des sondages expirés toutes les 5 minutes
    cron.schedule('*/5 * * * *', () => this._closeExpiredPolls(client));

    // Multiplicateur XP temporaire (reset à minuit)
    cron.schedule('0 0 * * *', () => UserRepository.setSetting('xp_multiplier', '1'));

    // Reset quotidien de la bourse aux emojis (minuit UTC)
    cron.schedule('0 0 * * *', () => this._resetBourse());

    // Vérification des contrats expirés toutes les 30 minutes
    cron.schedule('*/30 * * * *', () => this._expireContracts(client));

    // Nettoyage LFG expirés toutes les 10 minutes
    cron.schedule('*/10 * * * *', () => this._closeExpiredLFG(client));

    // Nettoyage du CooldownManager en mémoire toutes les heures
    cron.schedule('0 * * * *', () => CooldownManager.cleanup());

    // Nettoyage missions expirées chaque lundi à 3h30
    cron.schedule('30 3 * * 1', () => MissionRepository.cleanup());

    // Vérification des giveaways toutes les minutes
    cron.schedule('* * * * *', () => this._checkGiveaways(client));

    // Rappels personnels (outil IA createReminder) toutes les minutes
    cron.schedule('* * * * *', () => this._checkUserReminders(client));

    // Vectorisation des faits mémoire en attente (phase 3) toutes les 5 min
    cron.schedule('*/5 * * * *', () => MemoryService.processPending().catch(() => {}));

    logger.info('[Cron] Toutes les tâches planifiées ont démarré');
  }

  async _checkUserReminders(client) {
    try {
      const due = await UserReminder.find({ sent: false, remindAt: { $lte: Date.now() } }).limit(20);
      for (const r of due) {
        try {
          const channel = await client.channels.fetch(r.channelId).catch(() => null);
          if (channel?.isTextBased()) {
            await channel.send(`⏰ <@${r.discordId}> rappel : ${r.message}`).catch(() => {});
          }
          r.sent = true;
          await r.save();
        } catch (e) {
          logger.warn(`[Cron] Rappel ${r._id} : ${e.message}`);
          r.sent = true;
          await r.save().catch(() => {});
        }
      }
    } catch (e) {
      logger.warn(`[Cron] Erreur rappels personnels : ${e.message}`);
    }
  }

  async _checkGiveaways(client) {
    const now = Date.now();
    const active = await Giveaway.find({ endsAt: { $lte: now }, ended: false });

    for (const g of active) {
      g.ended = true;
      await g.save();

      try {
        const channel = await client.channels.fetch(g.channelId).catch(() => null);
        if (!channel) continue;

        const msg = await channel.messages.fetch(g.messageId).catch(() => null);

        if (g.participants.length === 0) {
          if (msg) await msg.edit({ components: [] });
          await channel.send(`❌ Le giveaway pour **${g.prize}** est terminé, mais il n'y a eu aucun participant.`);
          continue;
        }

        const winners = [];
        const participants = [...g.participants];
        for (let i = 0; i < Math.min(g.winnerCount, participants.length); i++) {
          const index = Math.floor(Math.random() * participants.length);
          winners.push(participants.splice(index, 1)[0]);
        }

        g.winners = winners;
        await g.save();

        if (msg) {
          const embed = msg.embeds[0];
          const newEmbed = embedBuilder.base(0x888780)
            .setTitle(`🏁 GIVEAWAY TERMINÉ : ${g.prize}`)
            .setDescription(`Gagnants : ${winners.map(w => `<@${w}>`).join(', ')}`)
            .setFooter({ text: 'Giveaway terminé' });
          await msg.edit({ embeds: [newEmbed], components: [] });
        }

        await channel.send(`🎉 Félicitations à ${winners.map(w => `<@${w}>`).join(', ')} qui gagne(nt) **${g.prize}** !`);
      } catch (err) {
        logger.error(`[Cron] Erreur giveaway ${g._id}: ${err.message}`);
      }
    }
  }

  async _sendRecap(client, hours) {
    const recapEnabled = (await UserRepository.getSetting('recap_enabled')) !== '0';
    if (!recapEnabled) return;
    const channelId = config.channels.recap;
    if (!channelId) return;
    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;
      const gameData = await GameRepository.getRecentGameStats(hours);
      await channel.send({ embeds: [embedBuilder.recap(hours, gameData)] });
      logger.info('[Cron] Récap envoyé');
    } catch (e) {
      logger.error(`[Cron] Erreur récap : ${e.message}`);
    }
  }

  async _sendReminder(client) {
    const reminder = await ReminderRepository.get();
    if (!reminder?.enabled) return;
    if (reminder.expiresAt && Date.now() > reminder.expiresAt) {
      await ReminderRepository.update({ enabled: false });
      return;
    }

    const channelId = config.channels.reminder;
    if (!channelId) return;
    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;
      await channel.send(`🎮 **Rappel** : ${reminder.message}`);
      logger.info('[Cron] Rappel envoyé');
    } catch (e) {
      logger.error(`[Cron] Erreur rappel : ${e.message}`);
    }
  }

  async _sendTopGames(client) {
    const channelId = config.channels.stats;
    if (!channelId) return;
    try {
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;
      const gameData = await GameRepository.getRecentGameStats(24);
      const top = Object.entries(gameData)
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 5);
      await channel.send({ embeds: [embedBuilder.topGames(24, top)] });
      logger.info('[Cron] Top jeux envoyé');
    } catch (e) {
      logger.error(`[Cron] Erreur top jeux : ${e.message}`);
    }
  }

  async _resetBourse() {
    try {
      const n = await EmojiStockRepository.dailyReset();
      logger.info('[Cron] Bourse reset : ' + n + ' emojis mis à jour');
    } catch (e) {
      logger.warn('[Cron] Erreur reset bourse : ' + e.message);
    }
  }

  async _expireContracts(client) {
    try {
      const expired = await ContractRepository.getExpired();
      for (const c of expired) {
        await ContractRepository.cancel(c._id);
        // BUG FIX: rembourser le clan commanditaire (pas seulement le 1er mercenaire)
        // Le reward appartient au clan qui a posté le contrat, pas aux mercenaires
        if (!c.completed) {
          // Rembourser le chef du clan (clanId est un ObjectId MongoDB, pas un discordId)
          const clan = await Clan.findById(c.clanId).catch(() => null);
          if (clan?.ownerId) {
            await UserRepository.addCoins(clan.ownerId, c.reward).catch(() => {});
            logger.info('[Cron] Contrat expiré remboursé à ' + clan.ownerId + ' (' + c.reward + ' coins) : ' + c._id);
          } else {
            logger.warn('[Cron] Clan introuvable pour remboursement contrat : ' + c._id);
          }
        }
      }
    } catch (e) {
      logger.warn('[Cron] Erreur expiration contrats : ' + e.message);
    }
  }

  async _closeExpiredLFG(client) {
    try {
      const expired = await LFGRepository.getExpired();
      if (!expired.length) return;
      const ids = expired.map(p => p._id);
      await LFGRepository.closeMany(ids);
      // Mettre à jour les messages Discord
      for (const post of expired) {
        if (!post.messageId || !post.channelId) continue;
        try {
          const ch  = await client.channels.fetch(post.channelId).catch(() => null);
          const msg = await ch?.messages.fetch(post.messageId).catch(() => null);
          if (msg) {
            const embed = msg.embeds[0];
            if (embed) await msg.edit({ components: [] }); // Retirer les boutons
          }
        } catch {}
      }
      logger.info('[Cron] ' + expired.length + ' LFG expirés fermés');
    } catch (e) {
      logger.warn('[Cron] Erreur nettoyage LFG : ' + e.message);
    }
  }

  async _closeExpiredPolls(client) {
    // BUG FIX: envelopper dans try/catch global pour éviter un crash silencieux
    let expired;
    try {
      expired = await PollRepository.getExpired();
    } catch (e) {
      logger.error('[Cron] Impossible de récupérer les sondages expirés : ' + e.message);
      return;
    }
    for (const poll of expired) {
      try {
        const channel = await client.channels.fetch(poll.channelId).catch(() => null);
        if (!channel?.isTextBased()) { 
          await PollRepository.delete(poll.messageId); 
          continue; 
        }
        // BUG FIX: message.fetch() après messages.fetch() était redondant et pouvait
        // écraser les réactions déjà chargées depuis le cache
        const message = await channel.messages.fetch(poll.messageId).catch(() => null);
        if (message) {
          const embed = embedBuilder.pollResult(poll.question, poll.options, message.reactions.cache);
          await message.edit({ embeds: [embed] });
        }
        await PollRepository.delete(poll.messageId);
        logger.info(`[Cron] Sondage ${poll.messageId} clôturé`);
      } catch (e) {
        logger.warn(`[Cron] Erreur clôture sondage ${poll.messageId}: ${e.message}`);
        await PollRepository.delete(poll.messageId);
      }
    }
  }
}

module.exports = new CronService();
