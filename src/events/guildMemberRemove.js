const ClanRepository     = require('../database/ClanRepository');
const ContractRepository = require('../database/ContractRepository');
const UserRepository     = require('../database/UserRepository');
const logger             = require('../utils/logger');

module.exports = {
  name: 'guildMemberRemove',
  async execute(member) {
    if (!member?.user || member.user.bot) return;
    try {
      const clan = await ClanRepository.findByMember(member.user.id).catch(() => null);
      if (!clan) return;

      const result = await ClanRepository.removeMember(clan._id, member.user.id);
      if (!result) return;

      if (result.dissolved) {
        // Clan dissous par départ du dernier membre : rembourser les contrats ouverts
        const contracts = await ContractRepository.cancelForClan(String(clan._id)).catch(() => []);
        for (const contract of contracts) {
          await ContractRepository.cancel(contract._id).catch(() => {});
          if (contract.sponsor !== 'nexus') {
            await UserRepository.addCoins(contract.posterId || clan.ownerId, contract.reward).catch(() => {});
          }
        }
        logger.info(`[Clans] Clan [${clan.tag}] dissous (dernier membre ${member.user.username} a quitté)`);
        return;
      }
      logger.info(`[Clans] ${member.user.username} retiré du clan [${result.clan.tag}]`);
    } catch (e) {
      logger.warn(`[Clans] guildMemberRemove : ${e.message}`);
    }
  },
};
