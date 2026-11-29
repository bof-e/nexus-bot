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
    // Hiérarchie : ni soi-même, ni le propriétaire, ni un rôle ≥ au sien
    const modMember = ctx.member;
    const targetMember = await ctx.guild.members.fetch(args.userId).catch(() => null);
    if (!targetMember) return { error: 'membre introuvable' };
    const target = targetMember.user;
    if (target.bot) return { error: 'impossible d\'avertir un bot' };
    if (target.id === ctx.user?.id || target.id === modMember?.id) return { error: 'impossible de s\'avertir soi-même' };
    if (target.id === ctx.guild.ownerId) return { error: 'impossible d\'avertir le propriétaire' };
    const me = ctx.guild.members.me;
    if (me && targetMember.roles.highest.position >= me.roles.highest.position) {
      return { error: 'rôle de la cible supérieur ou égal au mien — action impossible' };
    }
    if (modMember && targetMember.roles.highest.position >= modMember.roles.highest.position && target.id !== ctx.guild.ownerId) {
      return { error: 'la cible a un rôle égal ou supérieur au tien' };
    }
    const { count, sanction } = await require('../ModerationService').warn({
      guild: ctx.guild, target, moderator: ctx.user, reason: String(args.raison).slice(0, 300),
    });
    return { summary: `Warn ajouté à <@${target.id}> (${count} total)${sanction ? ` — sanction : ${sanction.label}` : ''}` };
  },
};
