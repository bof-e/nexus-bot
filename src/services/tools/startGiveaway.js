const GiveawayService = require('../GiveawayService');

module.exports = {
  name: 'startGiveaway',
  description: 'Lance un giveaway avec bouton Participer dans le salon',
  kind: 'write',
  requiredPermissions: ['ManageEvents'],
  parameters: {
    type: 'object',
    properties: {
      prix: { type: 'string', description: 'Ce qui est à gagner' },
      duree_minutes: { type: 'integer', minimum: 1, maximum: 40320, description: 'Durée en minutes' },
      gagnants: { type: 'integer', minimum: 1, maximum: 20, description: 'Nombre de gagnants (défaut 1)' },
    },
    required: ['prix', 'duree_minutes'],
  },
  preview: (a) => `Giveaway « ${a.prix} » — ${a.duree_minutes} min — ${a.gagnants ?? 1} gagnant(s)`,
  async execute(args, ctx) {
    await GiveawayService.start({
      channel: ctx.channel,
      prize: String(args.prix).slice(0, 100),
      durationMins: Number(args.duree_minutes),
      winnerCount: Number(args.gagnants) || 1,
    });
    return { summary: `Giveaway « ${args.prix} » lancé` };
  },
};
