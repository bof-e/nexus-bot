module.exports = {
  name: 'suggestTimeout',
  description: 'Propose un timeout (mise en sourdine) d\'un membre, en minutes (nécessite confirmation)',
  kind: 'mod',
  requiredPermissions: ['ModerateMembers'],
  parameters: {
    type: 'object',
    properties: {
      userId: { type: 'string', description: 'ID Discord du membre' },
      minutes: { type: 'integer', minimum: 1, maximum: 40320, description: 'Durée en minutes (max 28 jours)' },
      raison: { type: 'string', description: 'Raison' },
    },
    required: ['userId', 'minutes'],
  },
  preview: (a) => `Timeout <@${a.userId}> pendant ${a.minutes} min — ${a.raison || 'sans raison'}`,
  async execute(args, ctx) {
    const target = await ctx.guild.client.users.fetch(args.userId).catch(() => null);
    if (!target) return { error: 'membre introuvable' };
    if (target.bot) return { error: 'impossible de timeout un bot' };
    const minutes = Math.min(Math.max(Number(args.minutes) || 1, 1), 40320);
    await require('../ModerationService').timeout({
      guild: ctx.guild, target, moderator: ctx.user,
      minutes, reason: String(args.raison || 'Aucune raison').slice(0, 300),
    });
    return { summary: `<@${target.id}> en sourdine pendant ${minutes} min` };
  },
};
