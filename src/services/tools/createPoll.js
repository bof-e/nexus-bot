const PollService = require('../PollService');

module.exports = {
  name: 'createPoll',
  description: 'Crée un sondage avec réactions numérotées dans le salon',
  kind: 'write',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      question: { type: 'string', description: 'La question du sondage' },
      options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 8, description: 'Les options (2 à 8)' },
      duree_heures: { type: 'integer', minimum: 1, maximum: 168, description: 'Durée en heures (défaut 24)' },
      multiple: { type: 'boolean', description: 'Choix multiple autorisé (défaut false)' },
    },
    required: ['question', 'options'],
  },
  preview: (a) => `Sondage « ${a.question} » — ${(a.options || []).length} options — ${a.duree_heures ?? 24} h`,
  async execute(args, ctx) {
    const res = await PollService.create({
      channel: ctx.channel,
      creator: { id: ctx.discordId, username: ctx.user?.username || 'Nexus' },
      question: String(args.question).slice(0, 256),
      options: (args.options || []).map(o => String(o).slice(0, 100)),
      durationH: Number(args.duree_heures) || 24,
      multiple: !!args.multiple,
    });
    if (res.error) return res;
    return { summary: `Sondage « ${args.question} » créé` };
  },
};
