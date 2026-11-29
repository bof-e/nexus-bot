const MemoryService = require('../MemoryService');

module.exports = {
  name: 'searchServerKnowledge',
  description: 'Cherche dans la base de connaissance du serveur : règles, FAQ, patch notes, annonces. Toujours l\'utiliser pour les questions sur les règles ou l\'actualité du serveur.',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      requete: { type: 'string', description: 'Sujet recherché (ex: "règles vocal", "patch notes warframe")' },
    },
    required: ['requete'],
  },
  async execute(args, ctx) {
    if (!MemoryService.memoryEnabled()) return 'La mémoire n\'est pas activée.';
    const hits = await MemoryService.search({
      guildId: ctx.guild.id, kind: 'kb_chunk', query: args.requete,
    });
    if (!hits.length) return 'Rien dans la base de connaissance sur ce sujet.';
    return hits.map(h => `• ${h.text}${h.source ? `\n  _source : ${h.source}_` : ''}`).join('\n');
  },
};
