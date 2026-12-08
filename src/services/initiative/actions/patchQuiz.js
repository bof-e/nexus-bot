/**
 * Action « patchQuiz » — annonce le patch puis lance le quiz_flash
 * existant (qui privilégie déjà les questions issues des patch notes KB).
 */
const RandomEventService = require('../../RandomEventService');
const { postMessage } = require('./_post');

module.exports = {
  id: 'patchQuiz',
  tier: 'reward',
  cost: {},

  validate(params) {
    return !!params?.channelId;
  },

  async execute(params, ctx) {
    const eventId = params.eventId || 'quiz_flash';
    const res = await RandomEventService.launch(eventId, params.channelId);
    if (!res.ok) return { skipped: true, reason: res.reason };
    if (params.text) {
      await postMessage(params, ctx).catch(() => null);
    }
    return { channelId: params.channelId, launched: eventId };
  },
};
