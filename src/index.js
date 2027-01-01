// Chargement de la config en premier (valide les variables d'env)
const config = require('../config');
const logger = require('./utils/logger');

logger.info(`🚀 Démarrage de Nexus Bot v${require('../package.json').version}...`);

// Une promesse rejetée hors d'un handler (collecteurs, boutons, tâches de fond)
// ne doit jamais faire disparaître le bot sans trace exploitable.
process.on('unhandledRejection', (reason) => {
  logger.error(`[Process] Rejet non géré : ${reason?.stack || reason}`);
});

process.on('uncaughtException', (error) => {
  logger.error(`[Process] Exception non gérée : ${error?.stack || error}`);
});

// Fonction de démarrage asynchrone
async function bootstrap() {
  // Connexion DB
  const { connectDB } = require('./database/db');
  await connectDB();

  // Client Discord
  const { Client, GatewayIntentBits, Partials } = require('discord.js');

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildVoiceStates,
    ],
    partials: [
      Partials.User,
      Partials.Message,
      Partials.Channel,
      Partials.Reaction,
    ],
  });

  // Chargement des commandes et events
  const CommandLoader = require('./loaders/CommandLoader');
  const EventLoader = require('./loaders/EventLoader');

  CommandLoader.load(client);
  EventLoader.load(client);

  // BUG FIX: le redéploiement automatique à chaque démarrage consomme le rate-limit
  // de l'API Discord (max 200 deploys/jour globaux). On le limite au mode dev.
  // En production, utiliser `npm run deploy` manuellement.
  if (config.isDev) {
    try {
      const { REST, Routes } = require('discord.js');
      const rest = new REST({ version: '10' }).setToken(config.token);
      const slash = Array.from(client.commands.values()).map(c => c.data.toJSON());
      const ctx   = client.contextCommands ? Array.from(client.contextCommands.values()).map(c => c.data.toJSON()) : [];
      const commands = [...slash, ...ctx];

      if (config.guildId) {
        await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: commands });
        logger.info('[Deploy] Commandes enregistrées sur le serveur local (dev)');
      } else {
        await rest.put(Routes.applicationCommands(config.clientId), { body: commands });
        logger.info('[Deploy] Commandes enregistrées globalement (dev)');
      }
    } catch (err) {
      logger.error(`[Deploy] Erreur enregistrement commandes : ${err.message}`);
    }
  }

  // Serveur Express (keep-alive + dashboard)
  const { startServer } = require('./server');
  startServer(client);

  // Nettoyage cooldowns toutes les heures
  const CooldownManager = require('./services/CooldownManager');
  setInterval(() => CooldownManager.cleanup(), 3600 * 1000);

  const RateLimiter = require('./services/ai/RateLimiter');
  setInterval(() => RateLimiter.cleanup(), 3600 * 1000);

  // Connexion
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[Process] Arrêt ${signal} demandé`);
    try { await require('./database/ClanRepository').flushDailyXP(); } catch (e) { logger.warn(`[Process] flush XP clan : ${e.message}`); }
    try { await require('./services/VoiceTrackerService').shutdown(); } catch (e) { logger.warn(`[Process] fermeture vocal : ${e.message}`); }
    // Ne pas clôturer les sessions de jeu ouvertes : on horodate seulement le
    // dernier moment vu en jeu. Elles seront reprises ou clôturées proprement
    // au redémarrage (GameSessionService.reconcileOnStartup).
    try { await require('./database/GameRepository').touchOpenSessions(); } catch (e) { logger.warn(`[Process] horodatage jeux : ${e.message}`); }
    try { client.destroy(); } catch {}
    process.exit(0);
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  client.login(config.token).catch((err) => {
    logger.error(`[Login] Impossible de se connecter : ${err.message}`);
    process.exit(1);
  });
}

// Lancement
bootstrap();
