/**
 * Action « say » — message simple rédigé par gabarit (ou IA validée).
 * Tier social : aucun coût, aucune donnée de jeu modifiée.
 */
const { postMessage } = require('./_post');
const voice = require('../voice');

module.exports = {
  id: 'say',
  tier: 'social',
  cost: {},
  cooldownMs: 0,

  validate(params) {
    return !!(params?.text && params?.channelId) && voice.validateText(params.text, params.namedUsers || []);
  },

  dryRun(params) {
    return { ok: true, preview: params.text?.slice(0, 120) };
  },

  async execute(params, ctx) {
    return postMessage(params, ctx);
  },
};
