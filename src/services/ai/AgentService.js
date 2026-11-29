const LLMService             = require('./LLMService');
const VoiceTrackerService    = require('../VoiceTrackerService');
const AIConversationRepository = require('../../database/AIConversationRepository');
const WebSearchService       = require('../WebSearchService');
const NexusContextService    = require('../NexusContextService');
const { SYSTEM_PROMPT }      = require('./prompts');
const config                 = require('../../../config');
const logger                 = require('../../utils/logger');

// ─────────────────────────────────────────────────────────────────────────────
// AgentService — boucle d'outils minimale (phase 0).
// Deux outils déclarés ici au format OpenAI ; ToolRegistry arrive en phase 2.
// ─────────────────────────────────────────────────────────────────────────────

function formatSearchResults(results, query) {
  if (!results.length) return 'Aucun résultat trouvé pour "' + query + '".';
  return results.map((r, i) =>
    (i + 1) + '. **' + r.title + '**\n' + r.snippet + (r.url ? '\n→ ' + r.url : '')
  ).join('\n\n');
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'webSearch',
      description: 'Recherche des informations actuelles sur Internet. Utilise pour prix, dates de sortie, news, classements, etc.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Requête précise en français ou en anglais' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getNexusInfo',
      description: 'Retourne les infos sur les commandes de Nexus et les stats live du serveur. Utilise cet outil quand on demande ce que tu peux faire, comment fonctionne une commande, ou pour des stats.',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['commands', 'stats'],
            description: 'commands = infos sur les commandes | stats = données live du serveur',
          },
          query: {
            type: 'string',
            description: 'Pour commands : nom de la commande ou catégorie (ex: "clan", "/bourse", "all"). Pour stats : profile (profil perso de l\'utilisateur) | top | server | season | clans | missions',
          },
        },
        required: ['type'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'getVoiceInfo',
      description: 'Infos vocales du serveur : qui est en vocal, avec qui un membre passe du temps, stats vocales. Métadonnées uniquement, jamais le contenu des conversations.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['now', 'user', 'duos', 'stats'],
            description: 'now = salons vocaux en direct | user = salon actuel d\'un membre | duos = temps cumulé avec d\'autres membres | stats = heures de pointe et membres les plus présents',
          },
          userId: { type: 'string', description: 'ID Discord du membre ciblé (défaut : le demandeur)' },
          limit:  { type: 'integer', description: 'Nombre de duos à renvoyer (défaut 5, max 10)' },
          days:   { type: 'integer', description: 'Fenêtre en jours pour stats (défaut 7)' },
        },
        required: ['mode'],
      },
    },
  },
];

async function runTool(name, args, ctx) {
  if (name === 'webSearch') {
    const query = args?.query;
    if (!query) return { error: 'paramètre query manquant' };
    logger.debug(`[Agent] webSearch : "${query}"`);
    const res = await WebSearchService.search(query, 4);
    return formatSearchResults(res, query);
  }
  if (name === 'getNexusInfo') {
    const type = args?.type || 'commands';
    const query = args?.query;
    if (type === 'commands') {
      return NexusContextService.getCommands(query || 'all');
    }
    return NexusContextService.getLiveStats(query || 'server', ctx.discordId);
  }
  if (name === 'getVoiceInfo') {
    return VoiceTrackerService.getVoiceInfo(args?.mode || 'now', args || {}, ctx);
  }
  return { error: `outil inconnu : ${name}` };
}

/**
 * Génère une réponse à un message adressé à Nexus.
 * Gère historique, boucle d'outils (max AI_MAX_TOOL_ROUNDS) et persistance.
 * Renvoie le texte de la réponse, ou null si indisponible.
 * Lance les erreurs LLM (kind) pour que messageCreate décide du repli.
 */
async function respond({ channelId, userText, context = {}, discordId = null, author = null, ctx = {} }) {
  const history = await AIConversationRepository.getHistory(channelId);
  const prefix  = buildContextPrefix(context);
  const userContent = prefix ? prefix + '\n' + userText : userText;

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: userContent },
  ];

  const tools = TOOLS;
  let text = null;

  for (let round = 0; round < config.ai.maxToolRounds; round++) {
    const { message } = await LLMService.chatCompletion({ messages, tools });
    const calls = message?.tool_calls;

    if (!calls?.length) {
      text = message?.content?.trim() || null;
      break;
    }

    // Le message assistant (avec reasoning_content éventuel) est renvoyé tel quel.
    messages.push(message);
    for (const call of calls) {
      let result;
      try {
        const args = JSON.parse(call.function.arguments || '{}');
        const out = await runTool(call.function.name, args, { ...ctx, discordId });
        result = typeof out === 'string' ? out : JSON.stringify(out);
      } catch (e) {
        result = JSON.stringify({ error: `arguments invalides : ${e.message}` });
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: String(result).slice(0, 4000),
      });
    }
  }

  if (text === null) {
    text = 'Trop de réflexion pour un seul message. Reformule, noob.';
  }

  // On ne stocke que le texte du membre, pas le préfixe de contexte.
  await AIConversationRepository.push(channelId, userText, text, author).catch(e =>
    logger.warn(`[Agent] Historique : ${e.message}`)
  );
  return text;
}

function buildContextPrefix({ username, serverName, game }) {
  const parts = [];
  if (username)   parts.push('[Utilisateur : ' + username + ']');
  if (serverName) parts.push('[Serveur : ' + serverName + ']');
  if (game)       parts.push('[Joue actuellement à : ' + game + ']');
  return parts.join(' ');
}

module.exports = { respond };
