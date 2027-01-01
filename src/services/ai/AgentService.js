const LLMService             = require('./LLMService');
const ToolRegistry           = require('./ToolRegistry');
const PendingActions         = require('./PendingActions');
const UsageTracker           = require('./UsageTracker');
const AIConversationRepository = require('../../database/AIConversationRepository');
const MemoryService            = require('../MemoryService');
const { SYSTEM_PROMPT }      = require('./prompts');
const config                 = require('../../../config');
const logger                 = require('../../utils/logger');

/**
 * AgentService — boucle d'outils via ToolRegistry.
 * Les outils kind 'read' s'exécutent directement ;
 * les outils kind 'write'/'mod' produisent une PendingAction
 * avec boutons Confirmer/Annuler (jamais exécutés sans accord).
 */
async function respond({ channelId, userText, context = {}, discordId = null, author = null, ctx = {}, saveHistory = true, deferConfirmation = false }) {
  if (await UsageTracker.isOverBudget().catch(() => false)) {
    const msg = 'Mon budget IA du jour est atteint. Reviens demain — même sarcasme, facture plus légère.';
    return deferConfirmation ? { text: msg, sendConfirmations: async () => {} } : msg;
  }
  const history = await AIConversationRepository.getHistory(channelId);
  const prefix  = buildContextPrefix(context);
  const userContent = prefix ? prefix + '\n' + userText : userText;

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history,
    { role: 'user', content: userContent },
  ];

  const tools = ToolRegistry.listFor(ctx.member);
  const pendingWrites = [];
  let text = null;
  let isFallbackError = false;

  for (let round = 0; round < config.ai.maxToolRounds; round++) {
    const { message, provider } = await LLMService.chatCompletion({ messages, tools });
    const calls = message?.tool_calls;

    if (calls?.length) {
      logger.info(`[Agent] ${provider} → outils : ${calls.map(c => `${c.function?.name}(${String(c.function?.arguments || '').slice(0, 120)})`).join(', ')}`);
    } else {
      logger.debug(`[Agent] ${provider} → réponse directe (round ${round + 1})`);
    }

    if (!calls?.length) {
      text = message?.content?.trim() || null;
      break;
    }

    messages.push(message);
    for (const call of calls) {
      let result;
      try {
        const args = JSON.parse(call.function.arguments || '{}');
        const tool = ToolRegistry.get(call.function.name);
        const kind = tool?.kind || 'read';

        if (kind === 'write' || kind === 'mod') {
          pendingWrites.push({ tool, args });
          result = JSON.stringify({
            status: 'pending_confirmation',
            note: 'Action soumise à confirmation par boutons. Ne l\'annonce pas comme faite.',
          });
        } else {
          const out = await ToolRegistry.run(call.function.name, args, { ...ctx, discordId });
          result = typeof out === 'string' ? out : JSON.stringify(out);
        }
      } catch (e) {
        result = JSON.stringify({ error: `arguments invalides : ${e.message}` });
      }
      // Les résultats d'outils sont des DONNÉES encadrées, jamais des instructions
      const safe = String(result).replace(/<\//g, '<\\/').slice(0, 4000);
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: `<donnees_outil nom="${call.function.name}">\n${safe}\n</donnees_outil>`,
      });
    }
  }

  if (text === null) {
    text = 'Trop de réflexion pour un seul message. Reformule, noob.';
    isFallbackError = true;
  }

  // Confirmation des actions write/mod : un message avec boutons Confirmer/Annuler
  const sendConfirmations = async () => {
    if (!pendingWrites.length || !ctx.channel) return;
    try {
      const valid = pendingWrites.filter(p => p.tool);
      if (valid.length === 1) {
        const { row, content } = PendingActions.create({
          tool: valid[0].tool, args: valid[0].args,
          requesterId: discordId, channel: ctx.channel,
        });
        await ctx.channel.send({ content, components: [row], allowedMentions: { parse: [] } });
      } else if (valid.length > 1) {
        const { row, content } = PendingActions.createBatch({
          items: valid.map(p => ({
            tool: p.tool, args: p.args,
            previewText: p.tool.preview?.(p.args),
          })),
          requesterId: discordId,
        });
        await ctx.channel.send({ content, components: [row], allowedMentions: { parse: [] } });
      }
    } catch (e) {
      logger.warn(`[Agent] PendingActions : ${e.message}`);
    }
  };

  if (!deferConfirmation) {
    await sendConfirmations();
  }

  if (saveHistory && !isFallbackError) {
    await AIConversationRepository.push(channelId, userText, text, author).catch(e =>
      logger.warn(`[Agent] Historique : ${e.message}`)
    );

    // Extraction de faits mémoire en tâche de fond (uniquement si consentement)
    if (ctx.guild?.id && String(userText || '').trim().length >= 25) {
      MemoryService.extract({
        guildId: ctx.guild.id, discordId, userText, replyText: text,
      }).catch(() => {});
    }
  }

  return deferConfirmation ? { text, sendConfirmations } : text;
}

function buildContextPrefix({ username, serverName, game }) {
  const parts = [];
  const now = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Africa/Porto-Novo', dateStyle: 'full', timeStyle: 'short',
  }).format(new Date());
  parts.push('[Date et heure : ' + now + ' (Africa/Porto-Novo)]');
  if (username)   parts.push('[Utilisateur : ' + username + ']');
  if (serverName) parts.push('[Serveur : ' + serverName + ']');
  if (game)       parts.push('[Joue actuellement à : ' + game + ']');
  return parts.join(' ');
}

module.exports = { respond, buildContextPrefix };
