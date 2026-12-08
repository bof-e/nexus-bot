/**
 * Action « storyBeat » — publie un chapitre d'arc narratif puis avance
 * l'arc (StoryArcService.recordBeat). Le texte est déjà rendu par le
 * gouverneur via le bon gabarit story.*.
 */
const StoryArcService = require('../../StoryArcService');
const StoryArc = require('../../../database/models/StoryArc');
const { postMessage } = require('./_post');

module.exports = {
  id: 'storyBeat',
  tier: 'social',
  cost: {},

  validate(params) {
    return !!params?.arcId && !!params?.text && !!params?.channelId;
  },

  dryRun(params) {
    return { ok: true, preview: `Chapitre arc ${params.arcId}` };
  },

  async execute(params, ctx) {
    const arc = await StoryArc.findById(params.arcId).catch(() => null);
    if (!arc || arc.status !== 'active') return { skipped: true, reason: 'arc terminé ou inconnu' };
    const result = await postMessage(params, ctx);
    await StoryArcService.recordBeat(arc._id);
    return result;
  },
};
