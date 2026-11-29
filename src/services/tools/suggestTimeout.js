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
    const modMember = ctx.member;
    const targetMember = await ctx.guild.members.fetch(args.userId).catch(() => null);
    if (!targetMember) return { error: 'membre introuvable' };
    const target = targetMember.user;
    if (target.bot) return { error: 'impossible de timeout un bot' };
    if (target.id === ctx.user?.id || target.id === modMember?.id) return { error: 'impossible de se timeout soi-même' };
    if (target.id === ctx.guild.ownerId) return { error: 'impossible de timeout le propriétaire' };
    const me = ctx.guild.members.me;
    if (me && targetMember.roles.highest.position >= me.roles.highest.position) {
      return { error: 'rôle de la cible supérieur ou égal au mien — action impossible' };
    }
    if (modMember && targetMember.roles.highest.position >= modMember.roles.highest.position) {
      return { error: 'la cible a un rôle égal ou supérieur au tien' };
    }
    const minutes = Math.min(Math.max(Number(args.minutes) || 1, 1), 40320);
    await require('../ModerationService').timeout({
      guild: ctx.guild, target, moderator: ctx.user,
      minutes, reason: String(args.raison || 'Aucune raison').slice(0, 300),
    });
    return { summary: `<@${target.id}> en sourdine pendant ${minutes} min` };
  },
};
