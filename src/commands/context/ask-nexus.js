const { ContextMenuCommandBuilder, ApplicationCommandType, MessageFlags } = require('discord.js');
const AgentService = require('../../services/ai/AgentService');
const RateLimiter  = require('../../services/ai/RateLimiter');
const LLMService    = require('../../services/ai/LLMService');
const { sendSafeReply } = require('../../utils/messageSplit');
const logger        = require('../../utils/logger');

module.exports = {
  data: new ContextMenuCommandBuilder()
    .setName('Demander à Nexus')
    .setType(ApplicationCommandType.Message),

  async execute(interaction, client) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const rl = RateLimiter.check(interaction.user.id);
    if (!rl.ok) {
      return interaction.editReply({ content: rl.reason === 'daily_limit'
        ? RateLimiter.dailyLimitMessage()
        : 'Un peu de patience, je digère encore.' });
    }
    if (!RateLimiter.acquire(interaction.user.id, interaction.channelId)) {
      return interaction.editReply({ content: 'Un peu de patience, je digère encore.' });
    }
    const message = interaction.targetMessage;
    try {
      const typing = setInterval(() => interaction.channel?.sendTyping?.().catch(() => {}), 8000);
      const reply = await AgentService.respond({
        channelId: interaction.channelId,
        userText: `<message_cible auteur="${message.author.username.replace(/"/g, '')}">\n${String(message.cleanContent || message.content).replace(/<\//g, '<\\/').slice(0, 4000)}\n</message_cible>\n\nQuestion de ${interaction.user.username} : que penses-tu de ce message ?`,
        context: { username: message.author.username, serverName: interaction.guild?.name },
        discordId: interaction.user.id,
        author: interaction.user.username,
        ctx: { guild: interaction.guild, channel: interaction.channel, member: interaction.member, user: interaction.user },
      });
      clearInterval(typing);
      RateLimiter.release(interaction.channelId);
      if (!reply) return interaction.editReply({ content: 'Pas de réponse.' });
      // Réponse éphémère : on la découpe manuellement
      const { splitDiscordMessage } = require('../../utils/messageSplit');
      const parts = splitDiscordMessage(reply);
      for (let i = 0; i < parts.length; i++) {
        if (i === 0) await interaction.editReply({ content: parts[i] });
        else await interaction.followUp({ content: parts[i], flags: MessageFlags.Ephemeral });
      }
    } catch (e) {
      RateLimiter.release(interaction.channelId);
      logger.error(`[CtxMenu] Demander à Nexus : ${e.message}`);
      return interaction.editReply({ content: 'Erreur lors de la génération.' }).catch(() => {});
    }
  },
};
