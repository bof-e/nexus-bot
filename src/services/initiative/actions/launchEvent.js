/**
 * Action « launchEvent » — déclenche un événement existant via
 * RandomEventService.launch (raid, XP Rush, quiz flash, pluie, coffre).
 * Un seul événement actif à la fois ; le-minuteur filet reste le fallback.
 * Poste d'abord la phrase d'annonce du gouverneur, puis lance l'événement.
 */
const RandomEventService = require('../../RandomEventService');
const { postMessage } = require('./_post');

module.exports = {
  id: 'launchEvent',
  tier: 'reward', // les récompenses restent celles du tableau existant
  cost: {},

  validate(params) {
    return !!params?.eventId && !!params?.channelId;
  },

  effectiveCost() { return {}; },

  async execute(params, ctx) {
    const res = await RandomEventService.launch(params.eventId, params.channelId);
    if (!res.ok) return { skipped: true, reason: res.reason };
    // Phrase d'ambiance du gouverneur (facultative : l'événement parle déjà)
    if (params.text) {
      await postMessage(params, ctx).catch(() => null);
    }
    return { channelId: params.channelId, launched: params.eventId };
  },
};
