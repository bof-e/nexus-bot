/**
 * RandomEventService — Moteur d'événements aléatoires de Nexus
 *
 * Événements disponibles :
 *   xp_rush        — XP ×2 pour tout le monde pendant 30 min
 *   pluie_de_coins — Les 10 premiers à cliquer gagnent des coins
 *   quiz_flash     — Question rapide, le premier à répondre gagne
 *   boss_raid      — Boss collectif, butin distribué au prorata des dégâts
 *   coffre_mystere — Coffre à ouvrir, récompense aléatoire pour le premier
 */

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const EventConfig    = require('../database/models/EventConfig');
const ActiveEvent    = require('../database/models/ActiveEvent');
const UserRepository = require('../database/UserRepository');
const XPService      = require('./XPService');
const embedBuilder   = require('../utils/embedBuilder');
const quizData       = require('../database/quizData.json');
const config         = require('../../config');
const logger         = require('../utils/logger');

// ─── Catalogue des événements ────────────────────────────────────────────────
const EVENTS = {
  xp_rush: {
    id: 'xp_rush', label: '⚡ XP Rush',
    description: 'XP ×2 pour tous pendant 30 minutes',
    defaultMinH: 6, defaultMaxH: 18,
  },
  pluie_de_coins: {
    id: 'pluie_de_coins', label: '💰 Pluie de Coins',
    description: 'Les 10 premiers à cliquer récupèrent 20 à 150 coins',
    defaultMinH: 3, defaultMaxH: 10,
  },
  quiz_flash: {
    id: 'quiz_flash', label: '🧠 Quiz Flash',
    description: 'Question surprise — le premier à répondre gagne XP + coins',
    defaultMinH: 2, defaultMaxH: 8,
  },
  boss_raid: {
    id: 'boss_raid', label: '💀 Boss Raid',
    description: 'Boss collectif — butin partagé au prorata des dégâts infligés',
    defaultMinH: 8, defaultMaxH: 24,
  },
  coffre_mystere: {
    id: 'coffre_mystere', label: '🎁 Coffre Mystère',
    description: 'Coffre aléatoire — le premier à l\'ouvrir gagne une surprise',
    defaultMinH: 4, defaultMaxH: 12,
  },
};

const BOSS_LIST = [
  { name: 'Void Dragon',              hp: 150, emoji: '🐉' },
  { name: 'Shadow Titan',             hp: 200, emoji: '👹' },
  { name: 'Cosmic Warlord',           hp: 120, emoji: '👾' },
  { name: 'Iron Colossus',            hp: 180, emoji: '🤖' },
  { name: 'Riven the Last Ahamkara',  hp: 250, emoji: '🦎' },
  { name: 'Nether Serpent',           hp: 130, emoji: '🐍' },
  { name: 'Abyssal Overlord',         hp: 300, emoji: '👁️' },
];

const COFFRE_REWARDS = [
  { label: '🪙 Petit butin',     type: 'coins', min: 30,  max: 80  },
  { label: '💰 Beau butin',      type: 'coins', min: 100, max: 250 },
  { label: '💎 Jackpot !',       type: 'coins', min: 300, max: 600 },
  { label: '⚡ Énergie XP',      type: 'xp',    min: 50,  max: 150 },
  { label: '⭐ Réputation +5',   type: 'rep',   amount: 5          },
  { label: '🏅 Réputation +10',  type: 'rep',   amount: 10         },
];

// ─── Service ─────────────────────────────────────────────────────────────────
class RandomEventService {
  constructor() {
    this._timers = {}; // eventId → setTimeout handle
    this._client = null;
    this._activeUntil = 0; // verrou « un événement à la fois » (gouverneur, phase 3)
  }

  // Durée estimée d'un événement lancé par le gouverneur (minutes)
  static ACTIVE_MINUTES = {
    xp_rush: 30, pluie_de_coins: 3, quiz_flash: 2, boss_raid: 20, coffre_mystere: 5,
  };

  // ── Initialisation au démarrage ────────────────────────────────────────────
  async init(client) {
    this._client = client;

    // Créer les configs manquantes en base (idempotent)
    for (const [id, ev] of Object.entries(EVENTS)) {
      await EventConfig.findOneAndUpdate(
        { eventId: id },
        {
          $setOnInsert: {
            eventId: id, enabled: false,
            minIntervalH: ev.defaultMinH, maxIntervalH: ev.defaultMaxH,
          },
        },
        { upsert: true }
      );
    }

    // Planifier les événements activés
    const enabled = await EventConfig.find({ enabled: true });
    for (const cfg of enabled) this._schedule(cfg);

    // XP Rush : restaurer l'état après un redémarrage
    const rushUntil = parseInt(await UserRepository.getSetting('xp_rush_until') || '0', 10);
    if (rushUntil > Date.now()) {
      const remaining = rushUntil - Date.now();
      await UserRepository.setSetting('xp_multiplier', '2');
      await UserRepository.setSetting('event_active', '1');
      setTimeout(async () => {
        const currentUntil = parseInt(await UserRepository.getSetting('xp_rush_until') || '0', 10);
        if (currentUntil > Date.now() + 1000) return;
        await UserRepository.setSetting('xp_multiplier', '1');
        await UserRepository.setSetting('event_active', '0');
        await UserRepository.setSetting('xp_rush_until', '0');
        logger.info('[Events] XP Rush restauré puis terminé');
      }, remaining);
      logger.info(`[Events] XP Rush restauré (${Math.round(remaining/60000)} min restantes)`);
    } else if (rushUntil > 0) {
      await UserRepository.setSetting('xp_multiplier', '1');
      await UserRepository.setSetting('event_active', '0');
      await UserRepository.setSetting('xp_rush_until', '0');
    }

    // Purge des sessions d'événements expirées pendant le downtime
    try {
      const purged = await ActiveEvent.deleteMany({ endsAt: { $lte: new Date() } });
      if (purged.deletedCount) logger.info(`[Events] ${purged.deletedCount} session(s) d'événement expirée(s) purgée(s)`);
    } catch (e) {
      logger.warn(`[Events] Purge ActiveEvent : ${e.message}`);
    }

    // Rattacher les collecteurs d'événements interrompus par le redémarrage
    await this.restoreActive(client);

    logger.info(`[Events] ${enabled.length} événement(s) planifié(s)`);
  }

  // ── Persistance des sessions d'événements (reprise après redémarrage) ──────
  async _persist(eventId, channel, messageId, state, endsAt) {
    await ActiveEvent.findOneAndUpdate(
      { messageId },
      { $set: { eventId, guildId: channel.guildId || null, channelId: channel.id, state, endsAt } },
      { upsert: true }
    ).catch(e => logger.warn(`[Events] Persistance ${eventId} : ${e.message}`));
  }

  async _updateState(messageId, state) {
    await ActiveEvent.updateOne({ messageId }, { $set: { state } }).catch(() => {});
  }

  async _unpersist(messageId) {
    await ActiveEvent.deleteOne({ messageId }).catch(() => {});
  }

  /**
   * Recrée les collecteurs des événements encore en cours après un redémarrage.
   * Appelé depuis init() : les docs ActiveEvent non expirés sont rejoués
   * avec le temps restant.
   */
  async restoreActive(client) {
    const docs = await ActiveEvent.find({ endsAt: { $gt: new Date() } }).lean().catch(() => []);
    let restored = 0;
    for (const doc of docs) {
      try {
        const channel = await client.channels.fetch(doc.channelId).catch(() => null);
        const message = channel?.isTextBased()
          ? await channel.messages.fetch(doc.messageId).catch(() => null)
          : null;
        if (!channel?.isTextBased() || !message) {
          await this._unpersist(doc.messageId);
          continue;
        }
        const remaining = Math.max(1_000, doc.endsAt.getTime() - Date.now());
        const handler = this['_resume_' + doc.eventId];
        if (typeof handler !== 'function') {
          await this._unpersist(doc.messageId);
          continue;
        }
        const ok = await handler.call(this, channel, message, doc.state || {}, remaining);
        if (ok !== false) restored++;
        else await this._unpersist(doc.messageId);
      } catch (e) {
        logger.warn(`[Events] Restauration ${doc.eventId} : ${e.message}`);
        await this._unpersist(doc.messageId).catch(() => {});
      }
    }
    if (restored) logger.info(`[Events] ${restored} événement(s) actif(s) restauré(s) après redémarrage`);
    return restored;
  }

  // ── Planification (chaîne de setTimeout aléatoires tenant compte de lastTriggeredAt) ──
  _schedule(cfg) {
    if (this._timers[cfg.eventId]) clearTimeout(this._timers[cfg.eventId]);

    const minMs   = cfg.minIntervalH * 3_600_000;
    const maxMs   = Math.max(minMs, cfg.maxIntervalH * 3_600_000);
    const elapsed = cfg.lastTriggeredAt ? Math.max(0, Date.now() - cfg.lastTriggeredAt) : 0;
    const minLeft = Math.max(60_000, minMs - elapsed);
    const maxLeft = Math.max(minLeft, maxMs - elapsed);
    const delay   = Math.floor(Math.random() * (maxLeft - minLeft + 1)) + minLeft;
    const fireAt  = new Date(Date.now() + delay);

    logger.info(`[Events] "${cfg.eventId}" planifié dans ${(delay / 3_600_000).toFixed(1)}h (≈ ${fireAt.toLocaleTimeString('fr-FR')})`);

    this._timers[cfg.eventId] = setTimeout(() => this._trigger(cfg.eventId), delay);
  }

  // ── Déclenchement ──────────────────────────────────────────────────────────
  async _trigger(eventId) {
    const cfg = await EventConfig.findOne({ eventId });
    if (!cfg?.enabled) return;

    const channelId = cfg.channelId || config.channels.gaming;
    if (!channelId) {
      logger.warn(`[Events] Pas de salon configuré pour "${eventId}" — événement ignoré`);
      return this._schedule(cfg);
    }

    const channel = await this._client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) {
      logger.warn(`[Events] Salon introuvable pour "${eventId}"`);
      return this._schedule(cfg);
    }

    try {
      await EventConfig.updateOne({ eventId }, { lastTriggeredAt: Date.now() });
      await this['_run_' + eventId](channel);
      try {
        require('./NexusBus').publish('event.finished', {
          guildId: channel.guild?.id || null, channelId: channel.id,
          data: { eventId },
        });
      } catch {}
      logger.info(`[Events] "${eventId}" déclenché dans #${channel.name}`);
    } catch (e) {
      logger.error(`[Events] Erreur lors de "${eventId}" : ${e.message}`);
    }

    this._schedule(cfg);
  }

  // ── API publique (commande admin) ──────────────────────────────────────────
  async enable(eventId, client) {
    if (client) this._client = client;
    await EventConfig.updateOne({ eventId }, { enabled: true });
    const cfg = await EventConfig.findOne({ eventId });
    this._schedule(cfg);
    logger.info(`[Events] "${eventId}" activé`);
  }

  async disable(eventId) {
    await EventConfig.updateOne({ eventId }, { enabled: false });
    if (this._timers[eventId]) {
      clearTimeout(this._timers[eventId]);
      delete this._timers[eventId];
    }
    logger.info(`[Events] "${eventId}" désactivé`);
  }

  async updateConfig(eventId, changes) {
    await EventConfig.updateOne({ eventId }, changes);
    const cfg = await EventConfig.findOne({ eventId });
    if (cfg?.enabled) this._schedule(cfg);
  }

  /** Déclenche l'événement immédiatement (mode test admin) */
  async forceNow(eventId, channelId) {
    const cfg = await EventConfig.findOne({ eventId });
    if (!cfg) return false;

    const resolvedChannelId = channelId || cfg.channelId || config.channels.gaming;
    if (!resolvedChannelId) return false;

    const channel = await this._client.channels.fetch(resolvedChannelId).catch(() => null);
    if (!channel?.isTextBased()) return false;

    if (this._timers[eventId]) { clearTimeout(this._timers[eventId]); delete this._timers[eventId]; }

    await EventConfig.updateOne({ eventId }, { lastTriggeredAt: Date.now() });
    await this['_run_' + eventId](channel);
    if (cfg.enabled) this._schedule(cfg);
    return true;
  }

  getAllEvents() { return EVENTS; }

  /** Vrai si un événement lancé par le gouverneur est en cours. */
  isActive() { return Date.now() < this._activeUntil; }

  /**
   * Lancement public pour le Gouverneur d'initiatives (phase 3).
   * Contraintes : événement connu et activé dans EventConfig, minIntervalH
   * traité comme écart minimal depuis le dernier déclenchement, un seul
   * événement actif à la fois. Les minuteurs restent le filet de sécurité.
   * @returns {Promise<{ok:boolean, reason?:string}>}
   */
  async launch(eventId, channelRef, params = {}) {
    if (!EVENTS[eventId]) return { ok: false, reason: 'événement inconnu' };
    if (this.isActive()) return { ok: false, reason: 'un événement est déjà en cours' };

    const cfg = await EventConfig.findOne({ eventId }).catch(() => null);
    if (!cfg?.enabled) return { ok: false, reason: 'événement désactivé (/evenements)' };
    if (cfg.lastTriggeredAt && Date.now() - cfg.lastTriggeredAt < (cfg.minIntervalH || 0) * 3_600_000) {
      return { ok: false, reason: `intervalle min ${cfg.minIntervalH}h non écoulé` };
    }

    const channel = typeof channelRef === 'object' && channelRef?.isTextBased
      ? channelRef
      : await this._client.channels.fetch(channelRef).catch(() => null);
    if (!channel?.isTextBased()) return { ok: false, reason: 'salon introuvable' };

    try {
      await EventConfig.updateOne({ eventId }, { lastTriggeredAt: Date.now() });
      await this['_run_' + eventId](channel);
      try {
        require('./NexusBus').publish('event.finished', {
          guildId: channel.guild?.id || null, channelId: channel.id,
          data: { eventId, byGovernor: true },
        });
      } catch {}
      const mins = RandomEventService.ACTIVE_MINUTES[eventId] || 10;
      this._activeUntil = Date.now() + mins * 60_000;
      logger.info(`[Events] "${eventId}" lancé par le gouverneur dans #${channel.name}`);
      return { ok: true };
    } catch (e) {
      logger.error(`[Events] launch "${eventId}" : ${e.message}`);
      return { ok: false, reason: e.message };
    }
  }

  _budgetAlertedDay = null;
  async _alertBudgetOnce() {
    const today = new Date().toISOString().slice(0, 10);
    if (this._budgetAlertedDay === today) return;
    this._budgetAlertedDay = today; // réarmé chaque jour
    try {
      const UserRepository = require('../database/UserRepository');
      const channelId = await UserRepository.getSetting('log_channel');
      if (!channelId || !this._client) return;
      const channel = await this._client.channels.fetch(channelId).catch(() => null);
      await channel?.send('🚨 **Budget IA quotidien atteint** — fonctions ambiantes désactivées jusqu\'à demain. Le chat continue normalement.').catch(() => {});
    } catch {}
  }

  // ─────────────────────────────────────────────────────────────────────────
  // ── Implémentations ───────────────────────────────────────────────────────
  // ─────────────────────────────────────────────────────────────────────────

  async _run_xp_rush(channel) {
    const DURATION_MIN = 30;
    const rushUntil = Date.now() + DURATION_MIN * 60_000;
    await UserRepository.setSetting('xp_multiplier', '2');
    await UserRepository.setSetting('event_active', '1');
    await UserRepository.setSetting('xp_rush_until', String(rushUntil));

    await channel.send({
      embeds: [
        embedBuilder.base(0xFFD700)
          .setTitle('⚡ ÉVÉNEMENT — XP Rush !')
          .setDescription(
            `Pendant les **${DURATION_MIN} prochaines minutes**, tous vos gains d'XP sont **×2** !\n\n` +
            `🎮 Messages, sondages, quiz — tout rapporte le double.\n` +
            `⏱️ Se termine dans ${DURATION_MIN} minutes.`
          )
          .setTimestamp(),
      ],
    });

    setTimeout(async () => {
      const currentUntil = parseInt(await UserRepository.getSetting('xp_rush_until') || '0', 10);
      if (currentUntil > Date.now() + 1000) return;
      await UserRepository.setSetting('xp_multiplier', '1');
      await UserRepository.setSetting('event_active', '0');
      await UserRepository.setSetting('xp_rush_until', '0');
      channel.send({
        embeds: [
          embedBuilder.base(0x778899)
            .setTitle('⏱️ XP Rush — Terminé')
            .setDescription('Le multiplicateur ×2 est révolu. Merci pour votre participation !')
            .setTimestamp(),
        ],
      }).catch(() => {});
      logger.info('[Events] XP Rush terminé automatiquement');
    }, DURATION_MIN * 60_000);
  }

  async _run_pluie_de_coins(channel) {
    const MAX_CLAIMERS = 10;
    const TIMEOUT_MS   = 5 * 60_000;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('evt_coins_claim')
        .setLabel('Récupérer 💰')
        .setStyle(ButtonStyle.Success)
    );

    const msg = await channel.send({
      embeds: [
        embedBuilder.base(0xFFD700)
          .setTitle('💰 ÉVÉNEMENT — Pluie de Coins !')
          .setDescription(
            `Il pleut des coins sur le serveur ! 🌧️\n\n` +
            `Les **${MAX_CLAIMERS} premiers** à cliquer gagnent entre **20 et 150 coins** !\n` +
            `⏱️ Disparaît dans 5 minutes.`
          )
          .setTimestamp(),
      ],
      components: [row],
    });

    const claimers = new Set();
    await this._persist('pluie_de_coins', channel, msg.id, { claimers: [] }, new Date(Date.now() + TIMEOUT_MS));
    this._attachPluie(channel, msg, claimers, TIMEOUT_MS);
  }

  _attachPluie(channel, msg, claimers, timeMs) {
    const MAX_CLAIMERS = 10;
    const collector = msg.createMessageComponentCollector({
      filter: i => i.customId === 'evt_coins_claim' && i.message?.id === msg.id && i.guildId === channel.guild?.id,
      time: timeMs,
    });

    collector.on('collect', async i => {
      try {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        if (claimers.has(i.user.id)) {
          return i.editReply({ content: '❌ Tu as déjà récupéré ta part !' }).catch(() => {});
        }
        claimers.add(i.user.id);
        try {
          await this._updateState(msg.id, { claimers: [...claimers] });
          const amount = Math.floor(Math.random() * 131) + 20; // 20–150
          await UserRepository.addCoins(i.user.id, amount, i.user.username);
          await XPService.addXP(i.user.id, i.user.username, config.xp.participateEvent, channel.guild);
          await i.editReply({ content: `💰 Tu as récupéré **${amount} coins** et **+${config.xp.participateEvent} XP** ! Bien joué !` }).catch(() => {});
        } catch (dbErr) {
          claimers.delete(i.user.id);
          await i.editReply({ content: '❌ Erreur lors de la récupération, réessaie.' }).catch(() => {});
          throw dbErr;
        }
        if (claimers.size >= MAX_CLAIMERS) collector.stop('full');
      } catch (err) {
        logger.warn(`[Events] Erreur collecteur pluie_de_coins : ${err.message}`);
      }
    });

    collector.on('end', () => {
      this._unpersist(msg.id);
      const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('evt_coins_claim').setLabel('Terminé').setStyle(ButtonStyle.Secondary).setDisabled(true)
      );
      msg.edit({
        embeds: [
          embedBuilder.base(0x778899)
            .setTitle('💰 Pluie de Coins — Terminée')
            .setDescription(`**${claimers.size}** joueur(s) ont récupéré leurs coins. À la prochaine !`)
            .setTimestamp(),
        ],
        components: [disabledRow],
      }).catch(() => {});
    });
  }

  async _resume_pluie_de_coins(channel, message, state, remaining) {
    const claimers = new Set(state.claimers || []);
    if (claimers.size >= 10) {
      await this._unpersist(message.id);
      return false;
    }
    this._attachPluie(channel, message, claimers, remaining);
    return true;
  }

  async _run_quiz_flash(channel) {
    // Phase 4 : quiz généré par IA depuis les patch notes indexés en KB
    // (fonction 'evenements_ia'). Fallback sur quizData.json.
    let question = null;
    try {
      const Features = require('./ai/Features');
      const UsageTracker = require('./ai/UsageTracker');
      if (await Features.isEnabled('evenements_ia') && !(await UsageTracker.isOverBudget())) {
        question = await this._generatePatchQuiz();
      }
    } catch (e) {
      logger.debug(`[Events] Quiz IA : ${e.message}`);
    }
    if (!question) {
      question = quizData[Math.floor(Math.random() * quizData.length)];
    }
    const rewardXP   = question.xp * 2;
    const rewardCoins = question.xp * 3;
    const TIMEOUT_MS = question.timeLimit * 1_000;

    const RARITY_COLORS = { Common: 0x95A5A6, Rare: 0x3498DB, Epic: 0x9B59B6, Mythic: 0xFF6B35 };

    // Accroche variable (VariantService, fallback sur le texte par défaut)
    const quizIntro = await require('./VariantService').get('quiz_intro').catch(() => null);

    const msg = await channel.send({
      embeds: [
        embedBuilder.base(RARITY_COLORS[question.rarity] ?? 0x3498DB)
          .setTitle(`🧠 QUIZ FLASH — ${question.category}`)
          .setDescription(
            (quizIntro ? quizIntro + '\n\n' : '') +
            `**${question.question}**\n` +
            (question.options ? question.options.join('\n') + '\n\n' : '') +
            `📝 Tapez la réponse dans ce salon !\n` +
            `🏆 Récompense : **${rewardXP} XP** + **${rewardCoins} coins**\n` +
            `⏱️ Vous avez **${question.timeLimit} secondes** !`
          )
          .addFields(
            { name: '⭐ Rareté',   value: question.rarity,   inline: true },
            { name: '📂 Catégorie', value: question.category, inline: true }
          )
          .setTimestamp(),
      ],
    });

    await this._persist('quiz_flash', channel, msg.id,
      { question, rewardXP, rewardCoins }, new Date(Date.now() + TIMEOUT_MS));
    this._attachQuiz(channel, msg, question, rewardXP, rewardCoins, TIMEOUT_MS);
  }

  /** Filtre de réponse du quiz flash (exacte ou lettre d'option pour les QCM). */
  _quizMatcher(question) {
    const norm = str =>
      str.toLowerCase().trim()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, '').trim();

    // Accepte la réponse exacte, ou la lettre de la bonne option pour les QCM.
    const answerLetter = question.options && question.answer
      ? question.options.findIndex(option => norm(option) === norm(question.answer))
      : -1;
    const explicitLetter = String(question.answer || '').match(/^\s*([A-D])\s*[).:-]/i)?.[1]?.toLowerCase();
    const letterAnswer = explicitLetter || (answerLetter >= 0 ? String.fromCharCode(97 + answerLetter) : null);

    return m => {
      if (m.author.bot) return false;
      const content = norm(m.content);
      return content === norm(question.answer) || (letterAnswer !== null && content === letterAnswer);
    };
  }

  _attachQuiz(channel, msg, question, rewardXP, rewardCoins, timeMs) {
    const collector = channel.createMessageCollector({
      time: timeMs,
      filter: this._quizMatcher(question),
    });

    collector.on('collect', async m => {
      try {
        collector.stop('answered');
        await UserRepository.findOrCreate(m.author.id, m.author.username);
        await XPService.addXP(m.author.id, m.author.username, rewardXP, channel.guild);
        await UserRepository.addCoins(m.author.id, rewardCoins, m.author.username);
        m.react('✅').catch(() => {});
        msg.edit({
          embeds: [
            embedBuilder.base(0x2ECC71)
              .setTitle('🎉 Bonne réponse !')
              .setDescription(
                `<@${m.author.id}> a trouvé en premier !\n\n` +
                `✅ Réponse : **${question.answer}**\n` +
                `🏆 **+${rewardXP} XP** et **+${rewardCoins} coins** distribués !`
              )
              .setTimestamp(),
          ],
        }).catch(() => {});
      } catch (err) {
        logger.warn(`[Events] Erreur collecteur quiz_flash : ${err.message}`);
      }
    });

    collector.on('end', (_, reason) => {
      this._unpersist(msg.id);
      if (reason === 'answered') return;
      msg.edit({
        embeds: [
          embedBuilder.base(0xE74C3C)
            .setTitle('⏱️ Temps écoulé !')
            .setDescription(`Personne n'a trouvé... La réponse était : **${question.answer}**`)
            .setTimestamp(),
        ],
      }).catch(() => {});
    });
  }

  async _resume_quiz_flash(channel, message, state, remaining) {
    const { question, rewardXP, rewardCoins } = state;
    if (!question?.answer) {
      await this._unpersist(message.id);
      return false;
    }
    this._attachQuiz(channel, message, question, rewardXP || 0, rewardCoins || 0, remaining);
    return true;
  }

  /** Génère une question de quiz depuis le dernier patch note indexé en KB. */
  async _generatePatchQuiz() {
    const MemoryItem = require('../database/models/MemoryItem');
    const patch = await MemoryItem.findOne({ kind: 'kb_chunk', source: /^rss:/ })
      .sort({ createdAt: -1 }).select('text source').lean();
    if (!patch?.text) return null;

    const LLMService = require('./ai/LLMService');
    const json = await LLMService.generateJSON({
      system: 'Génère UNE question de quiz gaming à partir du patch note fourni. 4 choix avec indices A-D, une seule bonne réponse, explication courte.',
      prompt: `Patch note (${patch.source}) :\n"""\n${patch.text}\n"""\n\nJSON : {"question": "", "choix": ["A","B","C","D"], "reponse": "lettre correcte", "explication": ""}`,
      schemaHint: '{ "question": "", "choix": [], "reponse": "", "explication": "" }',
      tier: 'smart',
    });
    if (!json?.question || !Array.isArray(json.choix) || json.choix.length < 2) return null;
    const answer = String(json.reponse || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
    const idx = 'ABCD'.indexOf(answer[0]);
    if (idx < 0 || idx >= json.choix.length) return null;
    return {
      type: 'multiple_choice',
      question: String(json.question).slice(0, 300),
      answer: `${'ABCD'[idx]}. ${String(json.choix[idx]).slice(0, 100)}`,
      category: 'Patch notes',
      rarity: 'Rare',
      xp: 25, timeLimit: 30,
      options: json.choix.slice(0, 4).map((c, i) => `${'ABCD'[i]}. ${c}`),
      explication: String(json.explication || '').slice(0, 200),
    };
  }

  _bossHpBar(hp, maxHp) {
    const pct  = Math.max(0, Math.floor((hp / maxHp) * 100));
    const bars = Math.floor(pct / 5);
    const bar  = '█'.repeat(bars) + '░'.repeat(20 - bars);
    return { pct, bar, color: pct > 60 ? 0x2ECC71 : pct > 30 ? 0xF39C12 : 0xE74C3C };
  }

  _bossEmbed(boss, hp, participants = 0) {
    const { pct, bar, color } = this._bossHpBar(hp, boss.hp);
    return embedBuilder.base(color)
      .setTitle(`${boss.emoji} BOSS RAID — ${boss.name}`)
      .setDescription(
        `Un ennemi redoutable surgit des ténèbres !\n\n` +
        `❤️ **${hp} / ${boss.hp} HP**\n\`${bar}\` ${pct}%\n\n` +
        `⚔️ Chaque coup inflige **10 à 25 dégâts**. Attaquez ensemble !\n` +
        `👥 Participants : **${participants}**`
      )
      .setFooter({ text: 'Disparaît dans 10 minutes si non vaincu' })
      .setTimestamp();
  }

  /** Instantané persistable de l'état du boss (attackers en objet pour Mixed). */
  _bossSnapshot(ctx, bossIndex) {
    const attackers = {};
    for (const [uid, dmg] of ctx.attackers.entries()) {
      attackers[uid] = { dmg, name: ctx.names.get(uid) || null };
    }
    return { bossIndex, hp: ctx.hp, attackers };
  }

  async _run_boss_raid(channel) {
    const bossIndex = Math.floor(Math.random() * BOSS_LIST.length);
    const boss      = BOSS_LIST[bossIndex];
    const TIMEOUT_MS = 10 * 60_000;

    const ctx = {
      boss, hp: boss.hp,
      attackers: new Map(), names: new Map(), lastAttack: new Map(),
    };

    const btn = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('evt_boss_attack').setLabel('⚔️ Attaquer !').setStyle(ButtonStyle.Danger)
    );

    const msg = await channel.send({
      embeds: [this._bossEmbed(boss, ctx.hp, 0)],
      components: [btn],
    });

    ctx.msg = msg;
    ctx.channel = channel;
    await this._persist('boss_raid', channel, msg.id,
      this._bossSnapshot(ctx, bossIndex), new Date(Date.now() + TIMEOUT_MS));
    this._attachBoss(channel, msg, ctx, TIMEOUT_MS);
  }

  _bossEmbedFor(ctx) {
    return this._bossEmbed(ctx.boss, ctx.hp, ctx.attackers.size);
  }

  _attachBoss(channel, msg, ctx, timeMs) {
    const btn = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('evt_boss_attack').setLabel('⚔️ Attaquer !').setStyle(ButtonStyle.Danger)
    );

    const collector = msg.createMessageComponentCollector({
      filter: i => i.customId === 'evt_boss_attack',
      time: timeMs,
    });

    collector.on('collect', async i => {
      try {
        const now  = Date.now();
        const last = ctx.lastAttack.get(i.user.id) || 0;
        if (now - last < 3_000) {
          return i.reply({ content: '⏳ Attends un peu avant de ré-attaquer !', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
        ctx.lastAttack.set(i.user.id, now);

        const dmg = Math.floor(Math.random() * 16) + 10; // 10–25
        ctx.hp = Math.max(0, ctx.hp - dmg);
        ctx.attackers.set(i.user.id, (ctx.attackers.get(i.user.id) || 0) + dmg);
        ctx.names.set(i.user.id, i.user.username);
        await this._updateState(msg.id, this._bossSnapshotForMsg(ctx));

        if (ctx.hp <= 0) {
          await i.deferUpdate().catch(() => {});
          return collector.stop('defeated');
        }

        await i.reply({ content: `⚔️ **${i.user.displayName}** frappe pour **${dmg} dégâts** ! (${ctx.hp} HP restants)` })
          .catch(() => {});
        await msg.edit({ embeds: [this._bossEmbedFor(ctx)], components: [btn] }).catch(() => {});
      } catch (err) {
        logger.warn(`[Events] Erreur collecteur boss_raid : ${err.message}`);
      }
    });

    collector.on('end', async (_, reason) => {
      this._unpersist(msg.id);
      const disabledRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('evt_boss_attack').setLabel('Terminé').setStyle(ButtonStyle.Secondary).setDisabled(true)
      );

      if (reason === 'defeated') {
        // Distribuer le butin au prorata des dégâts
        const BASE_XP    = 40;
        const BASE_COINS = 80;
        const totalDmg   = [...ctx.attackers.values()].reduce((s, d) => s + d, 0) || 1;

        const lines = [];
        for (const [uid, dmg] of ctx.attackers.entries()) {
          const share    = dmg / totalDmg;
          const xpWon    = Math.max(10, Math.floor(BASE_XP    * share * ctx.attackers.size));
          const coinsWon = Math.max(15, Math.floor(BASE_COINS * share * ctx.attackers.size));
          await UserRepository.addCoins(uid, coinsWon, ctx.names.get(uid) || null).catch(() => {});
          // XP butin proportionnel + XP participation (config.xp.participateEvent)
          const totalXP = xpWon + config.xp.participateEvent;
          await XPService.addXP(uid, ctx.names.get(uid) || '?', totalXP, channel.guild).catch(() => {});
          lines.push(`<@${uid}> — **${dmg} dégâts** · +${totalXP} XP · +${coinsWon} coins`);
        }

        msg.edit({
          embeds: [
            embedBuilder.base(0xFFD700)
              .setTitle(`🏆 ${ctx.boss.emoji} ${ctx.boss.name} vaincu !`)
              .setDescription(
                `Le boss a été défait ! Voici les récompenses :\n\n` +
                (lines.join('\n') || '_Aucun participant_')
              )
              .setTimestamp(),
          ],
          components: [disabledRow],
        }).catch(() => {});
      } else {
        msg.edit({
          embeds: [
            embedBuilder.base(0x778899)
              .setTitle(`💨 ${ctx.boss.name} s'est enfui...`)
              .setDescription(
                `Le boss n'a pas été vaincu à temps. Il reviendra plus fort...\n\n` +
                `❤️ HP restants : **${ctx.hp} / ${ctx.boss.hp}**\n` +
                `👥 Participants : **${ctx.attackers.size}**`
              )
              .setTimestamp(),
          ],
          components: [disabledRow],
        }).catch(() => {});
      }
    });
  }

  _bossSnapshotForMsg(ctx) {
    const idx = BOSS_LIST.indexOf(ctx.boss);
    return this._bossSnapshot(ctx, idx >= 0 ? idx : 0);
  }

  async _resume_boss_raid(channel, message, state, remaining) {
    const boss = BOSS_LIST[state.bossIndex] || BOSS_LIST.find(b => b.name === state.boss?.name) || BOSS_LIST[0];
    const ctx = {
      boss, hp: Math.max(0, state.hp ?? boss.hp),
      attackers: new Map(), names: new Map(), lastAttack: new Map(),
      msg: message, channel,
    };
    for (const [uid, v] of Object.entries(state.attackers || {})) {
      ctx.attackers.set(uid, v.dmg || 0);
      if (v.name) ctx.names.set(uid, v.name);
    }
    this._attachBoss(channel, message, ctx, remaining);
    return true;
  }

  async _run_coffre_mystere(channel) {
    const TIMEOUT_MS = 10 * 60_000;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('evt_coffre_open').setLabel('🎁 Ouvrir le coffre').setStyle(ButtonStyle.Primary)
    );

    const msg = await channel.send({
      embeds: [
        embedBuilder.base(0x9B59B6)
          .setTitle('🎁 ÉVÉNEMENT — Coffre Mystère !')
          .setDescription(
            'Un coffre mystérieux est apparu dans le serveur !\n\n' +
            '**Le premier** à l\'ouvrir remporte une récompense aléatoire...\n' +
            'Peut-être un jackpot 💎, peut-être quelque chose de modeste — c\'est le mystère !\n\n' +
            '⏱️ Disparaît dans 10 minutes.'
          )
          .setTimestamp(),
      ],
      components: [row],
    });

    await this._persist('coffre_mystere', channel, msg.id,
      { opened: false, rewardDesc: '' }, new Date(Date.now() + TIMEOUT_MS));
    this._attachCoffre(channel, msg, TIMEOUT_MS);
  }

  _coffreDisabledRow(opened) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('evt_coffre_open')
        .setLabel(opened ? 'Ouvert' : 'Expiré')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true)
    );
  }

  _attachCoffre(channel, msg, timeMs) {
    const state = { opened: false, rewardDesc: '' };

    const collector = msg.createMessageComponentCollector({
      filter: i => i.customId === 'evt_coffre_open',
      max: 1,
      time: timeMs,
    });

    collector.on('collect', async i => {
      try {
        if (state.opened) return;
        state.opened = true;

        const reward = COFFRE_REWARDS[Math.floor(Math.random() * COFFRE_REWARDS.length)];

        if (reward.type === 'coins') {
          const amount = Math.floor(Math.random() * (reward.max - reward.min + 1)) + reward.min;
          await UserRepository.addCoins(i.user.id, amount, i.user.username);
          state.rewardDesc = `**${reward.label}**\n\n<@${i.user.id}> a trouvé **${amount} coins** ! 🎉`;
        } else if (reward.type === 'xp') {
          const amount = Math.floor(Math.random() * (reward.max - reward.min + 1)) + reward.min;
          await XPService.addXP(i.user.id, i.user.username, amount, channel.guild);
          state.rewardDesc = `**${reward.label}**\n\n<@${i.user.id}> a trouvé **${amount} XP** ! 🎉`;
        } else if (reward.type === 'rep') {
          await UserRepository.addReputation(i.user.id, reward.amount);
          state.rewardDesc = `**${reward.label}**\n\n<@${i.user.id}> a trouvé **+${reward.amount} réputation** ! 🎉`;
        }
        await this._updateState(msg.id, state);

        await i.reply({ content: `🎁 **${i.user.displayName}** ouvre le coffre...` }).catch(() => {});
      } catch (err) {
        logger.warn(`[Events] Erreur collecteur coffre_mystere : ${err.message}`);
      }
    });

    collector.on('end', async (collected, reason) => {
      this._unpersist(msg.id);

      if (state.opened && collected.size > 0) {
        const i = collected.first();
        // (la récompense a déjà été attribuée dans le 'collect') — on reconstruit juste l'embed final
        msg.edit({
          embeds: [
            embedBuilder.base(0xFFD700)
              .setTitle('🎁 Coffre Mystère — Ouvert !')
              .setDescription(state.rewardDesc || `<@${i.user.id}> a ouvert le coffre !`)
              .setTimestamp(),
          ],
          components: [this._coffreDisabledRow(true)],
        }).catch(() => {});
      } else if (reason === 'time' || !state.opened) {
        msg.edit({
          embeds: [
            embedBuilder.base(0x778899)
              .setTitle('🎁 Coffre Mystère — Expiré')
              .setDescription('Le coffre est reparti dans les ombres... Personne ne l\'a ouvert à temps.')
              .setTimestamp(),
          ],
          components: [this._coffreDisabledRow(false)],
        }).catch(() => {});
      }
    });
  }

  async _resume_coffre_mystere(channel, message, state, remaining) {
    // Coffre déjà ouvert avant le redémarrage : juste finaliser l'embed.
    if (state.opened) {
      await this._unpersist(message.id);
      await message.edit({
        embeds: [
          embedBuilder.base(0xFFD700)
            .setTitle('🎁 Coffre Mystère — Ouvert !')
            .setDescription(state.rewardDesc || 'Le coffre a été ouvert !')
            .setTimestamp(),
        ],
        components: [this._coffreDisabledRow(true)],
      }).catch(() => {});
      return true;
    }
    this._attachCoffre(channel, message, remaining);
    return true;
  }
}

module.exports = new RandomEventService();
