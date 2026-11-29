const { PermissionFlagsBits } = require('discord.js');

module.exports = {
  name: 'summarizeChannel',
  description: 'Résume les N derniers messages d\'un salon textuel visible par le demandeur',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      channelId: { type: 'string', description: 'ID du salon (défaut : salon actuel)' },
      limit: { type: 'integer', minimum: 10, maximum: 200, description: 'Nombre de messages (défaut 50)' },
    },
  },
  async execute(args, ctx) {
    const channel = args.channelId
      ? await ctx.guild.channels.fetch(args.channelId).catch(() => null)
      : ctx.channel;
    if (!channel?.isTextBased()) return { error: 'salon introuvable ou non textuel' };
    if (!channel.permissionsFor(ctx.member)?.has(PermissionFlagsBits.ViewChannel)) {
      return { error: 'salon non visible par le demandeur' };
    }
    if (!channel.permissionsFor(ctx.guild.members.me)?.has(PermissionFlagsBits.ReadMessageHistory)) {
      return { error: 'le bot ne peut pas lire l\'historique de ce salon' };
    }
    const limit = Math.min(Math.max(Number(args.limit) || 50, 10), 200);
    const msgs = await channel.messages.fetch({ limit });
    const lines = [...msgs.values()].reverse()
      .filter(m => !m.author.bot)
      .map(m => `${m.author.username} : ${m.cleanContent?.slice(0, 200) || m.content.slice(0, 200)}`)
      .slice(0, limit);
    if (!lines.length) return 'Aucun message récent dans ce salon.';
    return `Messages récents de #${channel.name} :\n` + lines.join('\n').slice(0, 8000);
  },
};
