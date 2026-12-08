/**
 * Action « revealShadow » — révélation d'un badge secret.
 * Ton dédié « 👻 », jamais de mention de rôle.
 */
const { postMessage } = require('./_post');
const voice = require('../voice');

module.exports = {
  id: 'revealShadow',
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
    return postMessage({ ...params, facts: { ...(params.facts || {}), register: 'nostalgique' } }, ctx);
  },
};
