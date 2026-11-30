const UserRepository = require('../database/UserRepository');
const randomResponses = require('../utils/randomResponses');
const embedBuilder = require('../utils/embedBuilder');
const logger = require('../utils/logger');

module.exports = {
  name: 'guildMemberAdd',
  async execute(member, client) {
    await UserRepository.findOrCreate(member.user.id, member.user.username);

    const msg = randomResponses.get('welcome', null, { user: member.user.username });
    logger.info(`[Welcome] ${member.user.username} a rejoint le serveur`);

    // Message dans le canal de bienvenue configuré
    const welcomeChannelId = await UserRepository.getSetting('welcome_channel_id');
    const welcomeChannel = welcomeChannelId
      ? await member.guild.channels.fetch(welcomeChannelId).catch(() => null)
      : member.guild.systemChannel;

    if (welcomeChannel?.isTextBased()) {
      const welcomeEmbed = embedBuilder.welcome(member.user, 0);
      await welcomeChannel.send({ content: `<@${member.user.id}>`, embeds: [welcomeEmbed] }).catch(() => {});
    }

    // DM d'accueil
    try {
      const dmEmbed = embedBuilder.welcome(member.user, 0);
      await member.user.send({ embeds: [dmEmbed] });
    } catch (e) {
      // DMs désactivés — pas bloquant
      logger.debug(`[Welcome] DM impossible pour ${member.user.username}`);
    }

    // Accueil IA : questions + rôles + suggestions (fonction désactivée par défaut)
    try {
      const Features = require('../services/ai/Features');
      if (await Features.isEnabled('accueil_ia')) {
        const OnboardingService = require('../services/OnboardingService');
        await OnboardingService.start(member);
      }
    } catch (e) {
      logger.warn(`[Onboarding] ${member.user.username} : ${e.message}`);
    }
  },
};
