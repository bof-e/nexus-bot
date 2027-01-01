const UserRepository = require('../database/UserRepository');
const embedBuilder   = require('../utils/embedBuilder');
const logger         = require('../utils/logger');

module.exports = {
  name: 'guildMemberAdd',
  async execute(member, client) {
    if (!member || member.user?.bot) return;

    try {
      await UserRepository.findOrCreate(member.user.id, member.user.username);
      logger.info(`[Welcome] ${member.user.username} a rejoint le serveur`);

      // Message public unique dans le canal de bienvenue configuré
      const welcomeChannelId = await UserRepository.getSetting('welcome_channel_id');
      const welcomeChannel = welcomeChannelId
        ? await member.guild.channels.fetch(welcomeChannelId).catch(() => null)
        : member.guild.systemChannel;

      if (welcomeChannel?.isTextBased()) {
        const welcomeEmbed = embedBuilder.welcome(member.user, member.guild?.memberCount || 0);
        await welcomeChannel.send({ content: `<@${member.user.id}>`, embeds: [welcomeEmbed] }).catch(() => {});
      }

      // En MP : soit l'accueil IA (questions + suggestions), soit un seul MP d'accueil si aucun salon public
      const Features = require('../services/ai/Features');
      if (await Features.isEnabled('accueil_ia')) {
        const OnboardingService = require('../services/OnboardingService');
        await OnboardingService.start(member);
      } else if (!welcomeChannel?.isTextBased()) {
        const dmEmbed = embedBuilder.welcome(member.user, member.guild?.memberCount || 0);
        await member.user.send({ embeds: [dmEmbed] }).catch(() => {
          logger.debug(`[Welcome] DM impossible pour ${member.user.username}`);
        });
      }
    } catch (e) {
      logger.warn(`[Welcome] Erreur accueil ${member.user?.username} : ${e.message}`);
    }
  },
};
