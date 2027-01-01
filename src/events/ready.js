const CronService        = require('../services/CronService');
const RandomEventService = require('../services/RandomEventService');
const PollRepository = require('../database/PollRepository');
const config = require('../../config');
const logger = require('../utils/logger');

const UserRepository = require('../database/UserRepository');
module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    logger.info(`✅ Nexus connecté en tant que ${client.user.username}`);

    // Réconciliation des sessions de jeu ouvertes : on conserve celles encore
    // en cours et on clôture les autres avec leur durée réelle (jamais 0s).
    try {
      const GameSessionService = require('../services/GameSessionService');
      const { kept, closed } = await GameSessionService.reconcileOnStartup(client);
      if (kept.length || closed.length) {
        logger.info(`[Ready] Sessions de jeu réconciliées : ${kept.length} conservée(s), ${closed.length} clôturée(s)`);
      }
    } catch (e) {
      logger.error(`[Ready] Erreur réconciliation sessions de jeu : ${e.message}`);
    }

    // Sondages expirés pendant le downtime
    try {
      const expired = await PollRepository.getExpired();
      for (const poll of expired) {
        try {
          const channel = await client.channels.fetch(poll.channelId).catch(() => null);
          if (channel?.isTextBased()) {
            const message = await channel.messages.fetch(poll.messageId).catch(() => null);
            if (message) {
              // BUG FIX: message.fetch() était redondant — messages.fetch() ci-dessus
              // a déjà chargé le message complet avec ses réactions depuis l'API Discord.
              const { pollResult } = require('../utils/embedBuilder');
              await message.edit({ embeds: [pollResult(poll.question, poll.options, message.reactions.cache)] });
            }
          }
          await PollRepository.delete(poll.messageId);
          logger.info(`[Ready] Sondage expiré clôturé : ${poll.messageId}`);
        } catch (e) {
          logger.warn(`[Ready] Erreur sondage expiré : ${e.message}`);
          await PollRepository.delete(poll.messageId);
        }
      }
    } catch (e) {
      logger.error(`[Ready] Erreur récupération sondages expirés : ${e.message}`);
    }

    try {
      await require('../services/PollService').restoreActive(client);
    } catch (e) {
      logger.error(`[Ready] Erreur restauration sondages actifs : ${e.message}`);
    }

    try {
      await require('../services/CooldownManager').restore();
    } catch (e) {
      logger.warn(`[Ready] Erreur restauration cooldowns : ${e.message}`);
    }

    // Statut du bot
    client.user.setPresence({
      activities: [{ name: '/help', type: 2 }],
      status: 'online',
    });

    // Démarrage des tâches cron
    CronService.start(client);

    // Amorçage du suivi vocal (sessions approxStart pour les membres déjà en vocal)
    try {
      const VoiceTrackerService = require('../services/VoiceTrackerService');
      await VoiceTrackerService.bootstrap(client);
    } catch (e) {
      logger.error('[Ready] Erreur bootstrap VoiceTracker : ' + e.message);
    }

    try {
      await require('./voiceStateUpdate').restoreTemporaryChannels(client);
    } catch (e) {
      logger.error('[Ready] Erreur restauration salons temporaires : ' + e.message);
    }

    try {
      await require('./voiceStateUpdate').rebuildTerritoryTracking(client);
    } catch (e) {
      logger.error('[Ready] Erreur reconstruction territoire vocal : ' + e.message);
    }

    // Alertes IA (solde DeepSeek, bascule secours) → salon de logs
    try {
      const LLMService = require('../services/ai/LLMService');
      const LogService = require('../services/LogService');
      LLMService.setAlertHandler(async (message) => {
        const guild = client.guilds.cache.first();
        if (guild) await LogService.log(guild, 'IA', 'Alerte système IA', message, 0xE74C3C);
      });
    } catch (e) {
      logger.warn('[Ready] Impossible de brancher les alertes IA : ' + e.message);
    }

    // Démarrage du moteur d'événements aléatoires
    try {
      await RandomEventService.init(client);
    } catch (e) {
      logger.error('[Ready] Erreur init RandomEventService : ' + e.message);
    }

    // Initialisation des flux RSS par défaut en base (idempotent)
    try {
      await require('../services/RSSService').ensureSeeded();
    } catch (e) {
      logger.warn('[Ready] Erreur init RSS : ' + e.message);
    }

    // Système nerveux : capteur de pouls + voix unique des reconnaissances (phase 1)
    const nervousModules = [
      ['PulseService',       () => require('../services/PulseService').init(client)],
      ['Announcer',          () => require('../services/Announcer').init(client)],
      ['InitiativeGovernor', () => require('../services/initiative/InitiativeGovernor').init(client)],
      ['LoreService',        () => require('../services/LoreService').init(client)],
    ];
    for (const [modName, initFn] of nervousModules) {
      try {
        initFn();
      } catch (e) {
        logger.error(`[Ready] Erreur init ${modName} : ${e.message}`);
      }
    }

    // Restauration du salon IA depuis la DB (persistance entre redémarrages)
    try {
      const savedAiChannel = await UserRepository.getSetting('ai_channel');
      if (savedAiChannel) {
        config.channels.ai = savedAiChannel;
        logger.info('[Ready] Salon IA restauré : ' + savedAiChannel);
      }
    } catch (e) {
      logger.warn('[Ready] Impossible de restaurer le salon IA : ' + e.message);
    }

    // Vérification des canaux configurés
    const configuredChannels = Object.values(config.channels).filter(Boolean);
    if (configuredChannels.length === 0) {
      logger.warn("[Ready] Aucun canal configuré — le bot sera silencieux.");
    }

    logger.info(`[Ready] ${client.guilds.cache.size} serveur(s) connecté(s)`);
  },
};
