const UserReminder = require('../../database/models/UserReminder');
const { parseIsoPortoNovo } = require('../../utils/dateTime');

module.exports = {
  name: 'createReminder',
  description: 'Crée un rappel personnel pour le demandeur à une date/heure donnée',
  kind: 'write',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Texte du rappel' },
      dans_minutes: { type: 'integer', minimum: 1, maximum: 10080, description: 'Rappel dans X minutes (max 7 jours). Alternative à remind_at' },
      remind_at: { type: 'string', description: 'Date/heure ISO 8601 alternative (ex: 2026-12-01T21:00:00Z)' },
    },
    required: ['message'],
  },
  preview: (a) => `Rappel : ${a.message} (${a.dans_minutes ? `dans ${a.dans_minutes} min` : a.remind_at || '?'})`,
  async execute(args, ctx) {
    let remindAt;
    if (args.remind_at) {
      remindAt = parseIsoPortoNovo(args.remind_at).getTime();
      if (isNaN(remindAt)) return { error: 'remind_at invalide (format ISO 8601)' };
    } else {
      remindAt = Date.now() + (Number(args.dans_minutes) || 60) * 60000;
    }
    if (remindAt <= Date.now()) return { error: 'la date de rappel est dans le passé' };
    if (remindAt > Date.now() + 30 * 86400000) return { error: 'maximum 30 jours' };

    await UserReminder.create({
      discordId: ctx.discordId,
      guildId: ctx.guild.id,
      channelId: ctx.channel.id,
      message: String(args.message).slice(0, 500),
      remindAt,
    });
    return { summary: `Rappel programmé pour <t:${Math.floor(remindAt / 1000)}:R> : « ${args.message} »` };
  },
};
