const HallOfFameService = require('../services/HallOfFameService');

module.exports = {
  name: 'messageReactionAdd',
  async execute(reaction, user, client) {
    // Ignore les réactions du bot lui-même
    if (user.bot) return;
    await HallOfFameService.handleReaction(reaction, user, client);
  },
};
