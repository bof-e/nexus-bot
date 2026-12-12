const { ContextMenuCommandBuilder, ApplicationCommandType, MessageFlags } = require('discord.js');
const LLMService = require('../../services/ai/LLMService');
const RateLimiter = require('../../services/ai/RateLimiter');
const logger    = require('../../utils/logger');

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName('Traduire')
    .setType(ApplicationCommandType.Message),

  async execute(interaction) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const message = interaction.targetMessage;
    const content = message.cleanContent || message.content || '';
    if (!content.trim()) {
      return interaction.editReply({ content: 'Ce message ne contient pas de texte à traduire.' });
    }
    const rl = RateLimiter.consumeUserQuota(interaction.user.id);
    if (!rl.ok) {
      return interaction.editReply({ content: rl.reason === 'daily_limit' ? RateLimiter.dailyLimitMessage() : 'Un peu de patience avant la prochaine traduction.' });
    }
    try {
      const translation = await LLMService.generateOnce({
        system: 'Tu es un traducteur. Traduis le texte suivant en français. Réponds UNIQUEMENT avec la traduction, sans commentaire ni guillemets.',
        prompt: content.slice(0, 4000),
        allowFallback: false,
      });
      if (translation && translation.length > 1900) {
        const { AttachmentBuilder } = require('discord.js');
        const file = new AttachmentBuilder(Buffer.from(translation, 'utf-8'), { name: 'traduction.txt' });
        return interaction.editReply({ content: '📄 Traduction trop longue, envoyée en fichier :', files: [file] });
      }
      await interaction.editReply({ content: translation ? `**Traduction :**\n${translation}` : 'Traduction impossible.' });
    } catch (e) {
      logger.error(`[CtxMenu] Traduire : ${e.message}`);
      await interaction.editReply({ content: 'Erreur lors de la traduction.' }).catch(() => {});
    }
  },
};
