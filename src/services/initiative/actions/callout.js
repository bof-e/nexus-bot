/**
 * Action « callout » — relance simple sans mention (escapade vite fait).
 */
const { postMessage } = require('./_post');
const voice = require('../voice');

module.exports = {
  id: 'callout',
  tier: 'social',
  cost: {},
  cooldownMs: 0,

  validate(params) {
    return !!(params?.text && params?.channelId) && voice.validateText(params.text, []);
  },

  dryRun(params) {
    return { ok: true, preview: params.text?.slice(0, 120) };
  },

  async execute(params, ctx) {
    return postMessage({ ...params, namedUsers: [] }, ctx);
  },
};
