module.exports = {
  name: 'suggestWarn',
  description: 'Propose un avertissement à un membre (nécessite confirmation du demandeur)',
  kind: 'mod',
  requiredPermissions: ['ModerateMembers'],
  parameters: {
    type: 'object',
    properties: {
      userId: { type: 'string', description: 'ID Discord du membre à avertir' },
      raison: { type: 'string', description: 'Raison de l\'avertissement' },
    },
    required: ['userId', 'raison'],
  },
  preview: (a) => `Warn <@${a.userId}> — ${a.raison}`,
  async execute(args, ctx) {
    const target = await ctx.guild.members.fetch(args.userId).then(m => m.user).catch(() => null)
      || await ctx.guild.client.users.fetch(args.userId).catch(() => null);
    if (!target) return { error: 'membre introuvable' };
    if (target.bot) return { error: 'impossible d\'avertir un bot' };
    const { count, sanction } = await require('../ModerationService').warn({
      guild: ctx.guild, target, moderator: ctx.user, reason: String(args.raison).slice(0, 300),
    });
    return { summary: `Warn ajouté à <@${target.id}> (${count} total)${sanction ? ` — sanction : ${sanction.label}` : ''}` };
  },
};
