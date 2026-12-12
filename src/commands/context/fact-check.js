const { ContextMenuCommandBuilder, ApplicationCommandType, MessageFlags } = require('discord.js');
const LLMService = require('../../services/ai/LLMService');
const RateLimiter = require('../../services/ai/RateLimiter');
const WebSearchService = require('../../services/WebSearchService');
const logger    = require('../../utils/logger');

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName('Fact-check')
    .setType(ApplicationCommandType.Message),

  async execute(interaction) {
    const rl = RateLimiter.consumeUserQuota(interaction.user.id);
    if (!rl.ok) {
      return interaction.editReply({ content: rl.reason === 'daily_limit' ? RateLimiter.dailyLimitMessage() : 'Un peu de patience avant la prochaine analyse.' });
    }
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const message = interaction.targetMessage;
    const content = message.cleanContent || message.content || '';
    if (!content.trim()) {
      return interaction.editReply({ content: 'Ce message ne contient pas d\'affirmation à vérifier.' });
    }
    try {
      // Recherche de sources pour recouper l'affirmation
      const sources = await WebSearchService.search(content.slice(0, 200), 3).catch(() => []);
      const srcText = sources.length
        ? '\n\nSources récentes :\n' + sources.map((s, i) => `${i + 1}. ${s.title} — ${s.snippet.slice(0, 150)}`).join('\n')
        : '';

      const parsed = await LLMService.generateJSON({
        system: 'Tu es Nexus, un bot Discord sarcastique et loyal. Vérifie l\'affirmation suivante en te basant sur les sources fournies (ou tes connaissances si aucune).',
        prompt: `Affirmation de ${message.author.username} :\n"""\n${content.slice(0, 3000)}\n"""${srcText}\n\nJSON attendu : {"verdict": "vrai"|"faux"|"imprecis"|"non_verifiable", "explication": "2 phrases max", "sources": ["titre1"]}`,
        schemaHint: '{ "verdict": "vrai"|"faux"|"imprecis"|"non_verifiable", "explication": "", "sources": [] }',
        allowFallback: false,
        tier: 'smart',
      });

      if (!parsed?.verdict) {
        return interaction.editReply({ content: 'Analyse impossible — le modèle n\'a pas renvoyé de verdict exploitable.' });
      }
      const emoji = { vrai: '✅', faux: '❌', imprecis: '⚠️', non_verifiable: '❓' }[parsed.verdict] || '❓';
      const srcs = (parsed.sources || []).map(s => `• ${s}`).join('\n');
      await interaction.editReply({
        content: `${emoji} **${parsed.verdict.toUpperCase()}**\n${parsed.explication || ''}${srcs ? '\n\nSources :\n' + srcs : ''}`,
      });
    } catch (e) {
      logger.error(`[CtxMenu] Fact-check : ${e.message}`);
      await interaction.editReply({ content: 'Erreur lors du fact-check.' }).catch(() => {});
    }
  },
};
