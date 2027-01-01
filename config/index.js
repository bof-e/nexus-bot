require('dotenv').config();

const required = ['TOKEN', 'CLIENT_ID', 'MONGODB_URI'];
const missing = required.filter(k => !process.env[k]);
if (missing.length) {
  console.error(`[Config] Variables d'environnement manquantes : ${missing.join(', ')}`);
  // En test (NODE_ENV=test) on avertit sans quitter : les tests unitaires
  // n'ont pas besoin d'un vrai .env.
  if (process.env.NODE_ENV !== 'test' && process.env.SKIP_ENV_CHECK !== '1') {
    process.exit(1);
  }
}

module.exports = {
  token: process.env.TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID || null,
  mongoUri: process.env.MONGODB_URI,
  port: parseInt(process.env.PORT || '3000', 10),
  adminApiKey: process.env.ADMIN_API_KEY || null,
  isDev: process.env.NODE_ENV !== 'production',

  channels: {
    recap:    process.env.RECAP_CHANNEL_ID    || null,
    reminder: process.env.REMINDER_CHANNEL_ID || null,
    updates:  process.env.UPDATE_CHANNEL_ID   || null,
    stats:    process.env.STATS_CHANNEL_ID    || null,
    gaming:   process.env.GCHANNEL_ID         || null,
    // Salon dédié IA — configurable via /ai salon
    ai:       process.env.AI_CHANNEL_ID       || null,
    // Salon Hub des salons vocaux temporaires
    voiceHub: process.env.VOICE_HUB_CHANNEL_ID || null,
  },

  // Clés IA & recherche web
  ai: {
    geminiKey:    process.env.GEMINI_API_KEY  || null,
    googleCseKey: process.env.GOOGLE_CSE_KEY  || null,
    googleCseId:  process.env.GOOGLE_CSE_ID   || null,
    serpApiKey:   process.env.SERP_API_KEY    || null,

    // DeepSeek (génération principale)
    deepseekKey:     process.env.DEEPSEEK_API_KEY || null,
    deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',

    // Gemini (embeddings + secours de génération optionnel)
    geminiBaseUrl: process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',

    // OpenRouter (secours gratuit — modèles :free)
    openrouterKey:     process.env.OPENROUTER_API_KEY || null,
    openrouterBaseUrl: process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1',

    models: {
      chat:        process.env.AI_MODEL_CHAT        || 'deepseek-chat',
      smart:       process.env.AI_MODEL_SMART       || 'deepseek-chat',
      fallback:    process.env.AI_MODEL_FALLBACK    || null,
      openrouter:  process.env.AI_MODEL_OPENROUTER  || 'deepseek/deepseek-chat-v3.1:free',
    },

    fallbackEnabled:        process.env.AI_FALLBACK_ENABLED === 'true',
    fallbackAfterFailures:  Number(process.env.AI_FALLBACK_AFTER_FAILURES || 3),
    fallbackCooldownSec:    Number(process.env.AI_FALLBACK_COOLDOWN_SEC   || 300),

    maxToolRounds:   Number(process.env.AI_MAX_TOOL_ROUNDS   || 4),
    userCooldownSec: Number(process.env.AI_USER_COOLDOWN_SEC || 5),
    dailyUserLimit:  Number(process.env.AI_DAILY_USER_LIMIT  || 100),
    dailyBudgetUsd:  Number(process.env.AI_DAILY_BUDGET_USD  || 1.00),
    maxConcurrentPerChannel: Number(process.env.AI_CHANNEL_CONCURRENCY || 2),

    memoryEnabled:    process.env.MEMORY_ENABLED !== 'false',
    embeddingModel:   process.env.EMBEDDING_MODEL || 'gemini-embedding-2',
    embeddingDim:     Number(process.env.EMBEDDING_DIM || 768),
    voiceHistoryDays: Number(process.env.VOICE_HISTORY_DAYS || 30),
  },

  roles: {
    rookie:  process.env.ROLE_ROOKIE_ID  || null,
    veteran: process.env.ROLE_VETERAN_ID || null,
    legend:  process.env.ROLE_LEGEND_ID  || null,
    vip:     process.env.ROLE_VIP_ID     || null,
  },

  // Système XP
  xp: {
    perMinutePlaying:  5,
    maxPerHourPlaying: 60,
    voteInPoll:        15,
    dailyBonus:        25,
    dailyBonusStreak:  2,   // multiplicateur par jour de streak
    participateEvent:  50,
    winDuel:           30,
    perMessage:        5,
    cooldownMessage:   120, // secondes entre 2 gains de XP par message
  },

  // Niveaux : XP requis = niveau² × 100
  levels: {
    formula: (lvl) => lvl * lvl * 100,
    rolesAt: { 5: 'rookie', 15: 'veteran', 30: 'legend' },
  },

  // RSS feeds (seed initial si la collection RSSFeed est vide)
  rssFeeds: {
    'Warframe':        'https://store.steampowered.com/feeds/news/app/230410/',
    'Genshin Impact':  'https://genshin-feed.com/feed/atom-fr-updates.xml',
    'Wuthering Waves': 'https://wutheringwaves.gg/news/notice/feed/',
  },

  // Gouverneur d'initiatives (phases 2-4 du plan d'évolution)
  initiative: {
    thetaDefault:     Number(process.env.INITIATIVE_THETA || 0.55),
    bootGraceMin:     Number(process.env.INITIATIVE_BOOT_GRACE_MIN || 10),
    quietStartHour:   Number(process.env.INITIATIVE_QUIET_START || 23), // Cotonou
    quietEndHour:     Number(process.env.INITIATIVE_QUIET_END   || 8),
    timezone:         'Africa/Porto-Novo',
    maxPerDay:        Number(process.env.INITIATIVE_MAX_PER_DAY    || 6),
    maxPerHour:       Number(process.env.INITIATIVE_MAX_PER_HOUR   || 2),
    minGapMin:        Number(process.env.INITIATIVE_MIN_GAP_MIN    || 40),
    channelCooldownMin: Number(process.env.INITIATIVE_CHANNEL_CD_MIN || 90),
    treasuryCoinsPerDay: Number(process.env.INITIATIVE_TREASURY_COINS || 400),
    treasuryXpPerDay:    Number(process.env.INITIATIVE_TREASURY_XP    || 400),
    llmShare:         Number(process.env.INITIATIVE_LLM_SHARE || 0.25), // part max du budget IA
    measurementDelayMin: Number(process.env.INITIATIVE_MEASURE_MIN || 30),
    maxNamedPerInitiative: 3,
    namedPerDay:      1,
    namedPerWeek:     4,
  },

  // Cooldowns (secondes)
  cooldowns: {
    daily:   79200, // 22h en secondes — cohérent avec le NexusContextService ('toutes les 22h')
    duel:    30,
    quiz:    30,
    sond:    30,
    stats:   30,
    missions: 30,
    'bourse:marche': 30,
    'bourse:portefeuille': 30,
    'bourse:acheter': 30,
    'bourse:vendre': 30,
    'bourse:cours': 30,
    tournoi: 60,
  },
};
