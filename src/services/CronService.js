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
const { TIMEZONE, portoNovoDateParts, portoNovoHour } = require('../utils/dateTime');

class CronService {
  start(client) {
    const schedule = (expression, task) => cron.schedule(expression, task, { timezone: TIMEZONE });
    // Récap toutes les 6h
    schedule('0 */6 * * *', () => this._sendRecap(client, 6));

    // Heartbeat des sessions de jeu actives (lastSeenAt + clôture si présence disparue)
    schedule('* * * * *', () => {
      require('./GameSessionService').syncActiveSessions(client)
        .catch(e => logger.warn(`[Cron] Heartbeat jeux : ${e.message}`));
    });

    // Rappels toutes les 6h (si activés)
    schedule('0 */6 * * *', () => this._sendReminder(client));

    // Top jeux quotidien à minuit
    schedule('0 0 * * *', () => this._sendTopGames(client));

    // Vérification RSS toutes les heures
    schedule('0 * * * *', async () => {
      const rssEnabled = (await UserRepository.getSetting('rss_enabled')) !== '0';
      if (rssEnabled) RSSService.checkAll(client);
    });

    // Nettoyage des sondages expirés toutes les 5 minutes
    schedule('*/5 * * * *', () => this._closeExpiredPolls(client));

    // Crédit territorial : 1/min pour chaque salon suivi (phase 1 — système nerveux)
    schedule('* * * * *', () => this._creditTerritories(client));

    // Échantillonnage vocal pour la baseline du pouls (1/min)
    schedule('* * * * *', () => {
      try { require('./PulseService').sampleVoiceAll(client); } catch {}
    });

    // Flush groupé de l'XP clan quotidienne (1/min max)
    schedule('* * * * *', () => {
      try { require('../database/ClanRepository').flushDailyXP(); } catch {}
    });

    // Consolidation horaire de la baseline PulseService
    schedule('7 * * * *', () => {
      try { require('./PulseService').consolidateHourly(client); } catch {}
    });

    // Multiplicateur XP temporaire (reset à minuit, sauf XP Rush encore actif)
    schedule('0 0 * * *', async () => {
      const rushUntil = parseInt(await UserRepository.getSetting('xp_rush_until') || '0', 10);
      if (rushUntil <= Date.now()) {
        await UserRepository.setSetting('xp_multiplier', '1');
      }
    });

    // Reset quotidien de la bourse aux emojis (minuit Porto-Novo)
    schedule('0 0 * * *', () => this._resetBourse());

    // Démarrage automatique des tournois arrivés à l'heure de début
    schedule('* * * * *', () => this._checkTournaments(client));

    // Vérification des contrats expirés toutes les 30 minutes
    schedule('*/30 * * * *', () => this._expireContracts(client));

    // Nettoyage LFG expirés toutes les 10 minutes
    schedule('*/10 * * * *', () => this._closeExpiredLFG(client));

    // Nettoyage du CooldownManager en mémoire toutes les heures
    schedule('0 * * * *', () => CooldownManager.cleanup());

    // Nettoyage missions expirées chaque lundi à 3h30
    schedule('30 3 * * 1', () => MissionRepository.cleanup());

    // Vérification des giveaways toutes les minutes
    schedule('* * * * *', () => this._checkGiveaways(client));

    // Récap hebdomadaire narré (dimanche 21h) — phase 4, fonction recap_hebdo
    schedule('0 21 * * 0', () => this._sendWeeklyRecap(client));

    // Rappels personnels (outil IA createReminder) toutes les minutes
    schedule('* * * * *', () => this._checkUserReminders(client));

    // Vectorisation des faits mémoire en attente (phase 3) toutes les 5 min
    schedule('*/5 * * * *', () => MemoryService.processPending().catch(() => {}));

    // Variantes de formulations IA (anti-répétition) — le 1er de chaque mois à 4h
    schedule('0 4 1 * *', () => require('./VariantService').generateMonthly().catch(() => {}));

    // Arcs narratifs (phase 5) : crée l'arc du jour pour chaque guilde à 19h40
    schedule('40 19 * * *', () => require('./StoryArcService').dailyTick(client).catch(() => {}));

    // Tableau de bord santé : agrégation quotidienne à 00:10 + rapport mensuel le 1er à 9h
    schedule('10 0 * * *', () => this._aggregateDailyStats(client));
    schedule('0 9 1 * *', () => this._sendMonthlyReport(client));

    // Campagne de clans : lancement lundi 18h, bilan dimanche 20h, bulletin chaque soir 20h (lun–sam)
    schedule('0 18 * * 1', () => require('./ClanCampaignService').startWeek(client).catch(() => {}));
    schedule('0 20 * * 0', () => require('./ClanCampaignService').finishWeek(client).catch(() => {}));
    schedule('0 20 * * 1-6', () => require('./ClanCampaignService').bulletin(client).catch(() => {}));

    // Gouverneur d'initiatives : passage toutes les 2 min (mode ombre/live)
    schedule('*/2 * * * *', () => {
      try { require('./initiative/InitiativeGovernor').tick(client); } catch {}
    });

    logger.info('[Cron] Toutes les tâches planifiées ont démarré');
  }

  /** Agrégation quotidienne pour le tableau de bord (une ligne/jour/guilde). */
  async _aggregateDailyStats(client) {
    try {
      const DailyStats = require('../database/models/DailyStats');
      const VoiceSession = require('../database/models/VoiceSession');
      const AIUsage = require('../database/models/AIUsage');
      const Warning = require('../database/models/Warning');
      const User = require('../database/models/User');
      for (const guild of client.guilds.cache.values()) {
        const gid = guild.id;
        // Membres actifs : union des users ayant gagné de l'XP message aujourd'hui
        // (User.lastMessageXP, timestamp ms) et des discordIds présents en vocal.
        // User n'a ni guildId ni updatedAt : on compte à l'échelle du bot
        // (serveur unique en pratique).
        // Agrège la journée ÉCOULÉE (hier) : à 00:10, « aujourd'hui » est vide.
        const today = portoNovoDateParts();
        // À 00:10 à Porto-Novo, agréger la journée civile locale terminée.
        const previousLocalDate = new Date(Date.UTC(today.year, today.month - 1, today.day, 12) - 24 * 3600_000);
        const day = previousLocalDate.toISOString().slice(0, 10);
        // Porto-Novo est UTC+1 sans heure d'été : minuit local = 23:00 UTC.
        const startOfDay = new Date(Date.UTC(
          previousLocalDate.getUTCFullYear(), previousLocalDate.getUTCMonth(), previousLocalDate.getUTCDate()
        ) - 3600_000);
        const endOfDay = new Date(startOfDay.getTime() + 24 * 3600_000);
        const dayRange = { $gte: startOfDay, $lt: endOfDay };
        const dayMs = { $gte: startOfDay.getTime(), $lt: endOfDay.getTime() };
        const [msgActive, voiceUsers, newMembers, voiceSessions, aiDoc, sanctions] = await Promise.all([
          User.find({ lastMessageXP: dayMs }).select('discordId').lean().catch(() => []),
          VoiceSession.distinct('discordId', { guildId: gid, joinedAt: dayRange }).catch(() => []),
          guild.members.cache.filter(m => m.joinedTimestamp && m.joinedTimestamp >= startOfDay.getTime() && m.joinedTimestamp < endOfDay.getTime()).size,
          VoiceSession.find({ guildId: gid, leftAt: dayRange }).select('durationSec joinedAt').lean().catch(() => []),
          // AIUsage est indexé par `date` ('YYYY-MM-DD'), sans timestamps Mongoose
          AIUsage.findOne({ date: day }).lean().catch(() => null),
          Warning.countDocuments({ guildId: gid, createdAt: dayRange }).catch(() => 0),
        ]);
        const active = new Set([...(msgActive || []).map(u => u.discordId), ...(voiceUsers || [])]).size;
        const aiAgg = aiDoc ? [{ req: aiDoc.requests || 0, cost: aiDoc.estimatedUsd || 0 }] : [];
        // Heure de pointe vocale en heure de Cotonou
        const byHour = {};
        for (const s of voiceSessions) {
          const h = portoNovoHour(new Date(s.joinedAt));
          byHour[h] = (byHour[h] || 0) + s.durationSec;
        }
        const peak = Object.entries(byHour).sort((a, b) => b[1] - a[1])[0];
        await DailyStats.findOneAndUpdate(
          { guildId: gid, date: day },
          { $set: {
            activeMembers: active, newMembers,
            voiceMinutes: Math.round(voiceSessions.reduce((s, v) => s + v.durationSec, 0) / 60),
            voicePeakHour: peak ? Number(peak[0]) : -1,
            aiRequests: aiAgg[0]?.req || 0, aiCostUsd: aiAgg[0]?.cost || 0,
            sanctions,
          } },
          { upsert: true }
        ).catch(() => {});
      }
      logger.info('[Cron] DailyStats agrégées');
    } catch (e) {
      logger.warn(`[Cron] DailyStats : ${e.message}`);
    }
  }

  /** Rapport mensuel DeepSeek sur les chiffres agrégés → salon staff. */
  async _sendMonthlyReport(client) {
    try {
      const Features = require('./ai/Features');
      if (!(await Features.isEnabled('rapport_mensuel'))) return;
      const DailyStats = require('../database/models/DailyStats');
      // La tâche tourne le 1er : produire exactement le mois civil terminé,
      // dans le même fuseau que les agrégats quotidiens.
      const today = portoNovoDateParts();
      const previousMonth = today.month === 1 ? 12 : today.month - 1;
      const previousYear = today.month === 1 ? today.year - 1 : today.year;
      const lastDay = new Date(Date.UTC(previousYear, previousMonth, 0)).getUTCDate();
      const monthPart = String(previousMonth).padStart(2, '0');
      const start = `${previousYear}-${monthPart}-01`;
      const end = `${previousYear}-${monthPart}-${String(lastDay).padStart(2, '0')}`;
      const rows = await DailyStats.find({ date: { $gte: start, $lte: end } }).sort({ date: 1 }).lean();
      if (!rows.length) return;

      const totals = rows.reduce((a, r) => ({
        active: a.active + r.activeMembers, voice: a.voice + r.voiceMinutes,
        ai: a.ai + r.aiRequests, cost: a.cost + r.aiCostUsd, sanctions: a.sanctions + r.sanctions,
        new: a.new + r.newMembers,
      }), { active: 0, voice: 0, ai: 0, cost: 0, sanctions: 0, new: 0 });
      const days = rows.length;

      const LLMService = require('./ai/LLMService');
      const text = await LLMService.generateOnce({
        purpose: 'recap',
        system: 'Tu es Nexus. Rédige un mini-rapport mensuel de santé du serveur Discord en 5-6 phrases : tendances, points forts, alertes, 3 recommandations concrètes. Ton sarcastique mais utile.',
        prompt: `Période ${start} → ${end} (${days} jours). Données agrégées : ${JSON.stringify({ totals, moyennes: { actifsJour: Math.round(totals.active / days), vocalMinJour: Math.round(totals.voice / days), coutIA: totals.cost.toFixed(2) } })}`,
        allowFallback: true, tier: 'smart',
      });
      if (!text) return;

      const channelId = await UserRepository.getSetting('staff_channel_id')
        || await UserRepository.getSetting('welcome_channel_id')
        || client.channels.cache.find(c => c.name?.includes('staff') || c.name?.includes('logs'))?.id;
      const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
      if (!channel?.isTextBased()) return;
      const embedBuilder = require('../utils/embedBuilder');
      await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
        .setTitle('📊 Rapport mensuel Nexus')
        .setDescription(text.slice(0, 3900))
        .setFooter({ text: `${start} → ${end}` }).setTimestamp()],
        allowedMentions: { parse: [] } }).catch(() => {});
    } catch (e) {
      logger.warn(`[Cron] Rapport mensuel : ${e.message}`);
    }
  }

  /** Récap hebdomadaire narré : données agrégées uniquement, jamais de contenu privé. */
  async _sendWeeklyRecap(client) {
    try {
      const Features = require('./ai/Features');
      const UsageTracker = require('./ai/UsageTracker');
      if (!(await Features.isEnabled('recap_hebdo'))) return;
      if (await UsageTracker.isOverBudget()) return;

      const channelId = await this._recapChannelId();
      if (!channelId) return;
      const channel = await client.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;
      const guild = channel.guild;

      const VoiceSession = require('../database/models/VoiceSession');
      const VoiceTerritory = require('../database/models/VoiceTerritory');
      const UserRepository = require('../database/UserRepository');

      const since = Date.now() - 7 * 86400000;
      const [recentVoice, topVocal, territories, topXP] = await Promise.all([
        VoiceSession.find({ guildId: guild.id, leftAt: { $gte: since } })
          .select('discordId channelId joinedAt leftAt').lean().catch(() => []),
        VoiceSession.aggregate([
          { $match: { leftAt: { $gte: since } } },
          { $group: { _id: '$discordId', total: { $sum: '$durationSec' } } },
          { $sort: { total: -1 } }, { $limit: 3 },
        ]).catch(() => []),
        VoiceTerritory.find({ capturedAt: { $gte: new Date(since) } }).sort({ capturedAt: -1 }).limit(5).lean().catch(() => []),
        UserRepository.topByXP(5).catch(() => []),
      ]);
      const topDuos = computeWeeklyDuos(recentVoice).slice(0, 3);

      // Ce que le Gouverneur a fait cette semaine (agrégats, phase 4)
      let initiativesLine = '';
      try {
        const InitiativeLog = require('../database/models/InitiativeLog');
        const [sent, outcomes, topTypes] = await Promise.all([
          InitiativeLog.countDocuments({ status: 'sent', sentAt: { $gte: since } }),
          InitiativeLog.aggregate([
            { $match: { status: 'sent', 'outcome.score': { $exists: true }, sentAt: { $gte: since } } },
            { $group: { _id: null, avg: { $avg: '$outcome.score' }, n: { $sum: 1 } } },
          ]).catch(() => []),
          InitiativeLog.aggregate([
            { $match: { status: 'sent', sentAt: { $gte: since } } },
            { $group: { _id: '$type', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 3 },
          ]).catch(() => []),
        ]);
        const o = outcomes[0];
        initiativesLine = `\n🎛️ **Initiatives Nexus** : ${sent} envoyée(s)` +
          (o?.n ? `, score moyen ${(o.avg * 100).toFixed(0)} % sur ${o.n} mesurée(s)` : '') +
          (topTypes.length ? ` — types : ${topTypes.map(t => `${t._id}×${t.n}`).join(', ')}` : '');
      } catch {}

      const nameOf = (id) => guild?.members?.cache?.get(id)?.displayName || `<@${id}>`;
      const data = {
        topDuos: topDuos.map(p => ({ a: nameOf(p.userA), b: nameOf(p.userB), heures: Math.round(p.secondsTogether / 36) / 100 })),
        topVocal: topVocal.map(v => ({ nom: nameOf(v._id), heures: Math.round(v.total / 36) / 100 })),
        territoires: territories.map(t => ({ clan: t.clanTag || t.clanName, quand: t.capturedAt })),
        topXP: (topXP || []).slice(0, 3).map((u, i) => ({ rang: i + 1, nom: u.username, xp: u.xp })),
      };

      const LLMService = require('./ai/LLMService');
      const text = await LLMService.generateOnce({
        purpose: 'recap',
        system: 'Tu es Nexus. Rédige un récap hebdomadaire du serveur Discord en 6-8 phrases, ton sarcastique et courtois, sections : faits marquants, duos vocaux, territoires, tops XP. Données agrégées uniquement, jamais de contenu privé.',
        prompt: JSON.stringify(data),
        allowFallback: false,
      });
      if (text) {
        const recapIntro = await require('./VariantService').get('recap_intro').catch(() => null);
        await channel.send({ embeds: [embedBuilder.base(0x9B59B6)
          .setTitle('📅 Récap de la semaine')
          .setDescription(((recapIntro ? recapIntro + '\n\n' : '') + text + initiativesLine).slice(0, 4000))
          .setTimestamp()] });
        logger.info('[Cron] Récap hebdomadaire envoyé');
      }
    } catch (e) {
      logger.warn(`[Cron] Récap hebdo : ${e.message}`);
    }
  }

  async _checkUserReminders(client) {
    try {
      const now = Date.now();
      const due = await UserReminder.find({ sent: false, remindAt: { $lte: now } }).limit(20);
      for (const r of due) {
        try {
          const channel = await client.channels.fetch(r.channelId).catch(() => null);
          if (!channel?.isTextBased()) {
            // Abandonner si le salon est introuvable depuis plus de 24h
            if (now - r.remindAt > 24 * 3600_000) {
              r.sent = true;
              await r.save().catch(() => {});
            }
            continue;
          }
          await channel.send({
            content: `<@${r.discordId}>`,
            embeds: [embedBuilder.base(0xF1C40F)
              .setTitle('⏰ Rappel personnel')
              .setDescription(r.message)
              .setTimestamp()],
            allowedMentions: { users: [r.discordId] },
          });
          r.sent = true;
          await r.save();
        } catch (e) {
          logger.warn(`[Cron] Rappel ${r._id} : ${e.message}`);
          if (e.code === 10003 || now - r.remindAt > 24 * 3600_000) {
            r.sent = true;
            await r.save().catch(() => {});
          }
        }
      }
    } catch (e) {
      logger.warn(`[Cron] Erreur rappels personnels : ${e.message}`);
    }
  }

  async _checkGiveaways(client) {
    const now = Date.now();
    const active = await Giveaway.find({ endsAt: { $lte: now }, ended: false });

    for (const candidate of active) {
      // Un seul processus peut réclamer le tirage : deux ticks rapprochés ou
      // deux instances ne doivent jamais annoncer deux listes de gagnants.
      const g = await Giveaway.findOneAndUpdate(
        { _id: candidate._id, ended: false, endsAt: { $lte: now } },
        { $set: { ended: true } },
        { new: true }
      );
      if (!g) continue;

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
        try {
          require('./NexusBus').publish('giveaway.ended', {
            guildId: channel.guild?.id || null,
            channelId: channel.id,
            actors: winners,
            data: { prize: g.prize, messageId: g.messageId },
          });
        } catch {}
      } catch (err) {
        logger.error(`[Cron] Erreur giveaway ${g._id}: ${err.message}`);
      }
    }
  }

  /** Salon récap : réglage /config salon > RECAP_CHANNEL_ID. */
  async _recapChannelId() {
    return (await UserRepository.getSetting('recap_channel_id').catch(() => null))
      || config.channels.recap;
  }

  async _sendRecap(client, hours) {
    const recapEnabled = (await UserRepository.getSetting('recap_enabled')) !== '0';
    if (!recapEnabled) return;
    const channelId = await this._recapChannelId();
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
    const topGamesEnabled = (await UserRepository.getSetting('top_games_enabled')) !== '0';
    if (!topGamesEnabled) return;
    // Ordre de priorité : réglage /config salon > STATS_CHANNEL_ID > salon gaming
    const channelId = (await UserRepository.getSetting('stats_channel_id').catch(() => null))
      || config.channels.stats
      || config.channels.gaming;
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
        if (!c.completed && c.sponsor !== 'nexus') { // contrats Nexus : remboursement nul (trésorerie)
          // Rembourser le chef du clan (clanId est un ObjectId MongoDB, pas un discordId)
          const recipientId = c.posterId || (await Clan.findById(c.clanId).catch(() => null))?.ownerId;
          if (recipientId) {
            await UserRepository.addCoins(recipientId, c.reward).catch(() => {});
            logger.info('[Cron] Contrat expiré remboursé à ' + recipientId + ' (' + c.reward + ' coins) : ' + c._id);
          } else {
            logger.warn('[Cron] Clan introuvable pour remboursement contrat : ' + c._id);
          }
        }
      }
    } catch (e) {
      logger.warn('[Cron] Erreur expiration contrats : ' + e.message);
    }
  }

  /**
   * Crédit territorial : pour chaque salon temporaire suivi, XP de clan
   * proportionnel aux minutes écoulées depuis le dernier crédit.
   * Le clan dominant est (re)calculé par voiceStateUpdate à chaque mouvement.
   */
  async _creditTerritories(client) {
    try {
      const voiceEvent = require('../events/voiceStateUpdate');
      const tracking = voiceEvent.territoryTracking;
      if (!tracking || !tracking.size) return;
      const ClanRepository = require('../database/ClanRepository');
      const VoiceTerritory = require('../database/models/VoiceTerritory');
      const now = Date.now();
      for (const [channelId, info] of tracking) {
        const channel = client.channels.cache.get(channelId);
        if (!channel || channel.members.size === 0) continue;
        const minutes = Math.floor((now - info.startTs) / 60_000);
        if (minutes <= 0) continue;
        info.startTs = now;
        try {
          await ClanRepository.addXP(info.clanId, minutes * (voiceEvent.territoryXpPerMin || 2));
          await VoiceTerritory.updateOne({ channelId }, { $inc: { minutesHeld: minutes } });
        } catch (e) {
          logger.debug('[Cron] Crédit territoire ' + channelId + ' : ' + e.message);
        }
      }
    } catch (e) {
      logger.debug('[Cron] _creditTerritories : ' + e.message);
    }
  }

  async _closeExpiredLFG(client) {
    try {
      const expired = await LFGRepository.getExpired();
      if (!expired.length) return;
      const ids = expired.map(p => p._id);
      await LFGRepository.closeMany(ids);
      try {
        const NexusBus = require('./NexusBus');
        for (const post of expired) {
          NexusBus.publish('lfg.expired', {
            guildId: null, channelId: post.channelId || null,
            data: { game: post.game, creatorId: post.discordId },
          });
        }
      } catch {}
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

  async _checkTournaments(client) {
    try {
      const Tournament = require('../database/models/Tournament');
      const { buildBracket, progressEmbed } = require('../commands/social/tournoi');
      const due = await Tournament.find({ status: 'inscriptions', startsAt: { $lte: new Date() } }).limit(10);
      for (const t of due) {
        if (t.players.length < 2) {
          // Pas assez de joueurs après 24h de retard -> annuler
          if (Date.now() - t.startsAt.getTime() > 24 * 3600_000) {
            t.status = 'termine';
            await t.save().catch(() => {});
          }
          continue;
        }
        const bracket = buildBracket(t.players, t.format);
        const started = await Tournament.findOneAndUpdate(
          { _id: t._id, status: 'inscriptions' },
          { $set: { status: 'en_cours', bracket } },
          { new: true }
        );
        if (!started) continue;
        const ch = await client.channels.fetch(started.channelId).catch(() => null);
        if (ch?.isTextBased()) {
          const msg = started.messageId ? await ch.messages.fetch(started.messageId).catch(() => null) : null;
          if (msg) await msg.edit({ embeds: [progressEmbed(started)], components: [] }).catch(() => {});
          else await ch.send({ embeds: [progressEmbed(started)] }).catch(() => {});
        }
        logger.info(`[Cron] Tournoi ${started._id} démarré automatiquement (${started.players.length} joueurs)`);
      }
    } catch (e) {
      logger.warn(`[Cron] Tournois auto : ${e.message}`);
    }
  }
}

/** Calcule les duos vocaux sur la fenêtre des sessions récentes (en secondes). */
function computeWeeklyDuos(sessions) {
  const byChannel = new Map();
  for (const s of sessions || []) {
    if (!s.channelId || !s.discordId || !s.joinedAt || !s.leftAt || s.leftAt <= s.joinedAt) continue;
    if (!byChannel.has(s.channelId)) byChannel.set(s.channelId, []);
    byChannel.get(s.channelId).push(s);
  }
  const pairs = new Map();
  for (const list of byChannel.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.discordId === b.discordId) continue;
        const overlap = Math.min(a.leftAt, b.leftAt) - Math.max(a.joinedAt, b.joinedAt);
        if (overlap <= 0) continue;
        const [userA, userB] = a.discordId < b.discordId ? [a.discordId, b.discordId] : [b.discordId, a.discordId];
        const key = `${userA}:${userB}`;
        pairs.set(key, { userA, userB, secondsTogether: (pairs.get(key)?.secondsTogether || 0) + Math.round(overlap / 1000) });
      }
    }
  }
  return [...pairs.values()].sort((x, y) => y.secondsTogether - x.secondsTogether);
}

const instance = new CronService();
instance.computeWeeklyDuos = computeWeeklyDuos;
module.exports = instance;
