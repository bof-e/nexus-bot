/**
 * Action « rallyClan » — ralliement d'un clan en retard + contrat
 * mercenaire subventionné par Nexus (sponsor 'nexus', remboursement nul,
 * récompense ≤ 300 coins payée par la trésorerie du jour).
 */
const ContractRepository = require('../../../database/ContractRepository');
const { postMessage } = require('./_post');
const voice = require('../voice');

const MAX_REWARD = 300;

module.exports = {
  id: 'rallyClan',
  tier: 'reward',
  cost: { coins: 0 }, // remplacé par effectiveCost() selon les params

  validate(params) {
    return !!params?.clanId && !!params?.channelId;
  },

  effectiveCost(params) {
    return { coins: Math.min(MAX_REWARD, params?.reward || 0), xp: 0 };
  },

  dryRun(params) {
    return { ok: true, preview: `Ralliement [${params.tag}] + contrat ${Math.min(MAX_REWARD, params.reward || 0)} coins` };
  },

  async execute(params, ctx) {
    const reward = Math.min(MAX_REWARD, params.reward || 0);
    let contract = null;
    if (reward > 0) {
      contract = await ContractRepository.create(
        params.clanId, params.name || 'Clan', params.tag || '???',
        reward, params.xpTarget || 2000, 24, 'nexus'
      ).catch(e => { require('../../../utils/logger').warn(`[Governor] contrat Nexus : ${e.message}`); return null; });
    }

    const result = await postMessage(params, ctx);
    // Log de transparence : le contrat subventionné est tracé
    if (contract) {
      const logger = require('../../../utils/logger');
      logger.info(`[Governor] contrat Nexus ${contract._id} : ${reward} coins pour [${params.tag}]`);
    }
    return { ...result, contractId: contract?._id?.toString() || null, treasury: { coins: reward, xp: 0 } };
  },
};
