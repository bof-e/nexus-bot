const { ContextMenuCommandBuilder, ApplicationCommandType, MessageFlags } = require('discord.js');
const LLMService = require('../../services/ai/LLMService');
const logger    = require('../../utils/logger');

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName('Résumer')
    .setType(ApplicationCommandType.Message),

  async execute(interaction) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const message = interaction.targetMessage;
    const content = message.cleanContent || message.content || '';
    if (!content.trim()) {
      return interaction.editReply({ content: 'Ce message ne contient pas de texte à résumer.' });
    }
    try {
      const summary = await LLMService.generateOnce({
        system: 'Tu es Nexus. Résume le message Discord suivant en 2-3 phrases maximum, en français, ton sarcastique et concis.',
        prompt: `Message de ${message.author.username} :\n"""\n${content.slice(0, 4000)}\n"""`,
      });
      await interaction.editReply({ content: summary || 'Impossible de résumer ce message.' });
    } catch (e) {
      logger.error(`[CtxMenu] Résumer : ${e.message}`);
      await interaction.editReply({ content: 'Erreur lors de la génération.' }).catch(() => {});
    }
  },
};
