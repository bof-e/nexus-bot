/**
 * Action « cheer » — félicitation générique (variante de say, ton « fête »).
 */
const { postMessage } = require('./_post');
const voice = require('../voice');

module.exports = {
  id: 'cheer',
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
    return postMessage({ ...params, facts: { ...(params.facts || {}), register: 'fete' } }, ctx);
  },
};
