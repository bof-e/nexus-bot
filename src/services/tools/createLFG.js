const LFGService = require('../LFGService');

module.exports = {
  name: 'createLFG',
  description: 'Crée une annonce LFG pour trouver des coéquipiers de jeu',
  kind: 'write',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      jeu: { type: 'string', description: 'Nom du jeu' },
      description: { type: 'string', description: 'Mode, rang, heure de la session…' },
      places: { type: 'integer', minimum: 2, maximum: 20, description: 'Nombre de places (défaut 4)' },
      duree_heures: { type: 'integer', minimum: 1, maximum: 24, description: 'Durée en heures (défaut 3)' },
    },
    required: ['jeu'],
  },
  preview: (a) => `LFG ${a.jeu} — ${a.places ?? 4} places — ${a.duree_heures ?? 3} h`,
  async execute(args, ctx) {
    const res = await LFGService.createPost({
      channel: ctx.channel,
      discordId: ctx.discordId,
      game: String(args.jeu).slice(0, 50),
      description: String(args.description || '').slice(0, 200),
      slots: Math.min(Math.max(Number(args.places) || 4, 2), 20),
      durationH: Math.min(Math.max(Number(args.duree_heures) || 3, 1), 24),
    });
    if (res.error === 'existing') return { error: res.message };
    return { summary: `LFG **${args.jeu}** créé dans ${ctx.channel} (${res.post._id})` };
  },
};
