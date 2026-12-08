/**
 * Action « proposeDuel » — Nexus lance une belle pierre-feuille-ciseaux
 * entre deux membres via des boutons dans le salon (DuelService).
 */
const DuelService = require('../../DuelService');

module.exports = {
  id: 'proposeDuel',
  tier: 'social',
  cost: {},

  validate(params) {
    return !!params?.challengerId && !!params?.targetId && params.challengerId !== params.targetId;
  },

  dryRun(params) {
    return { ok: true, preview: `Duel ${params.challengerId} vs ${params.targetId}` };
  },

  async execute(params, ctx) {
    const { guild, channel } = ctx;
    if (!guild || !channel?.isTextBased()) return { skipped: true, reason: 'contexte invalide' };
    const challenger = await guild.members.fetch(params.challengerId).then(m => m.user).catch(() => null);
    const target = await guild.members.fetch(params.targetId).then(m => m.user).catch(() => null);
    if (!challenger || !target) return { skipped: true, reason: 'membre introuvable' };

    const r = await DuelService.propose({ channel, challenger, target });
    if (!r.ok) return { skipped: true, reason: r.reason };
    return { message: r.message, channelId: channel.id, namedUsers: [params.challengerId, params.targetId] };
  },
};
