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

    // Récap hebdomadaire narré (dimanche 21h) — phase 4, fonction recap_hebdo
    cron.schedule('0 21 * * 0', () => this._sendWeeklyRecap(client));

    // Rappels personnels (outil IA createReminder) toutes les minutes
    cron.schedule('* * * * *', () => this._checkUserReminders(client));

    // Vectorisation des faits mémoire en attente (phase 3) toutes les 5 min
    cron.schedule('*/5 * * * *', () => MemoryService.processPending().catch(() => {}));

    // Variantes de formulations IA (anti-répétition) — le 1er de chaque mois à 4h
    cron.schedule('0 4 1 * *', () => require('./VariantService').generateMonthly().catch(() => {}));

    logger.info('[Cron] Toutes les tâches planifiées ont démarré');
  }

  /** Récap hebdomadaire narré : données agrégées uniquement, jamais de contenu privé. */
  async _sendWeeklyRecap(client) {
    try {
      const Features = require('./ai/Features');
      const UsageTracker = require('./ai/UsageTracker');
      if (!(await Features.isEnabled('recap_hebdo'))) return;
      if (await UsageTracker.isOverBudget()) return;

      const channelId = config.channels.recap;
      if (!channelId) return;
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;

      const VoicePair = require('../database/models/VoicePair');
      const VoiceSession = require('../database/models/VoiceSession');
      const VoiceTerritory = require('../database/models/VoiceTerritory');
      const UserRepository = require('../database/UserRepository');

      const since = Date.now() - 7 * 86400000;
      const [topDuos, topVocal, territories, topXP] = await Promise.all([
        VoicePair.find({}).sort({ secondsTogether: -1 }).limit(3).lean().catch(() => []),
        VoiceSession.aggregate([
          { $match: { leftAt: { $gte: since } } },
          { $group: { _id: '$discordId', total: { $sum: '$durationSec' } } },
          { $sort: { total: -1 } }, { $limit: 3 },
        ]).catch(() => []),
        VoiceTerritory.find({ capturedAt: { $gte: new Date(since) } }).sort({ capturedAt: -1 }).limit(5).lean().catch(() => []),
        UserRepository.topByXP(5).catch(() => []),
      ]);

      const guild = channel.guild;
      const nameOf = (id) => guild?.members?.cache?.get(id)?.displayName || `<@${id}>`;
      const data = {
        topDuos: topDuos.map(p => ({ a: nameOf(p.userA), b: nameOf(p.userB), heures: Math.round(p.secondsTogether / 36) / 100 })),
        topVocal: topVocal.map(v => ({ nom: nameOf(v._id), heures: Math.round(v.total / 36) / 100 })),
        territoires: territories.map(t => ({ clan: t.clanTag || t.clanName, quand: t.capturedAt })),
        topXP: (topXP || []).slice(0, 3).map((u, i) => ({ rang: i + 1, nom: u.username, xp: u.xp })),
      };

      const LLMService = require('./ai/LLMService');
      const text = await LLMService.generateOnce({
        system: 'Tu es Nexus. Rédige un récap hebdomadaire du serveur Discord en 6-8 phrases, ton sarcastique et courtois, sections : faits marquants, duos vocaux, territoires, tops XP. Données agrégées uniquement, jamais de contenu privé.',
        prompt: JSON.stringify(data),
        allowFallback: false,
      });
      if (text) {
        const recapIntro = await require('./VariantService').get('recap_intro').catch(() => null);
        await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
          .setTitle('📅 Récap de la semaine')
          .setDescription(((recapIntro ? recapIntro + '\n\n' : '') + text).slice(0, 4000))
          .setTimestamp()] });
        logger.info('[Cron] Récap hebdomadaire envoyé');
      }
    } catch (e) {
      logger.warn(`[Cron] Récap hebdo : ${e.message}`);
    }
  }

  async _checkUserReminders(client) {
    try {
      const due = await UserReminder.find({ sent: false, remindAt: { $lte: Date.now() } }).limit(20);
      for (const r of due) {
        try {
          const channel = await client.channels.fetch(r.channelId).catch(() => null);
          if (channel?.isTextBased()) {
            await channel.send({ embeds: [embedBuilder.base(0xF1C40F)
              .setTitle('⏰ Rappel personnel')
              .setDescription(`<@${r.discordId}> — ${r.message}`)
              .setTimestamp()] }).catch(() => {});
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
          await channel.send({ embeds: [embedBuilder.base(0x95A5A6)
            .setTitle('🏁 Giveaway terminé')
            .setDescription(`Le giveaway pour **${g.prize}** est clos — aucun participant.`)
            .setTimestamp()] });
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

        await channel.send({ embeds: [embedBuilder.base(0xFFD700)
          .setTitle('🎉 Giveaway — Gagnants annoncés')
          .setDescription(`Félicitations à ${winners.map(w => `<@${w}>`).join(', ')} qui gagne(nt) **${g.prize}** !`)
          .setTimestamp()] });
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
      await channel.send({ embeds: [embedBuilder.base(0x3498DB)
        .setTitle('🎮 Rappel du serveur')
        .setDescription(reminder.message)
        .setTimestamp()] });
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
