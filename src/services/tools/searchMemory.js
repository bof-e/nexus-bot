const MemoryService = require('../MemoryService');

module.exports = {
  name: 'searchMemory',
  description: 'Cherche dans les faits mémorisés durables sur les membres (jeux, main, rang, plateforme, horaires, préférences). Nécessite le consentement mémoire.',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      requete: { type: 'string', description: 'Ce qu\'on cherche à savoir (ex: "main de X", "rang de Y")' },
      membre: { type: 'string', description: 'ID Discord du membre visé (défaut : le demandeur)' },
    },
    required: ['requete'],
  },
  async execute(args, ctx) {
    if (!MemoryService.memoryEnabled()) return 'La mémoire n\'est pas activée sur ce bot.';

    const targetId = args.membre || ctx.discordId;
    const isSelf = targetId === ctx.discordId;
    const consent = await MemoryService.hasConsent(targetId);
    if (!consent) return isSelf
      ? 'Ce membre n\'a pas activé la mémoire (/memoire activer).'
      : 'Ce membre n\'a pas consenti à la mémoire.';

    const hits = await MemoryService.search({
      guildId: ctx.guild.id, kind: 'user_fact',
      discordId: targetId, query: args.requete, requesterId: ctx.discordId,
    });
    if (!hits.length) return 'Aucun souvenir pertinent trouvé.';
    return hits.map(h => `• ${h.text} (${h.category}${h.source ? ', ' + h.source : ''})`).join('\n');
  },
};
