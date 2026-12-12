const { parseIsoPortoNovo } = require('../../utils/dateTime');

module.exports = {
  name: 'createScheduledEvent',
  description: 'Crée un événement planifié Discord (gaming, ranked, session…) dans le serveur',
  kind: 'write',
  requiredPermissions: ['CreateEvents'],
  parameters: {
    type: 'object',
    properties: {
      nom: { type: 'string', description: 'Nom de l\'événement' },
      description: { type: 'string', description: 'Description' },
      debut: { type: 'string', description: 'Date/heure ISO 8601 de début (ex: 2026-12-01T21:00:00Z)' },
      duree_minutes: { type: 'integer', minimum: 15, maximum: 10080, description: 'Durée en minutes (défaut 120)' },
      salon_vocal_id: { type: 'string', description: 'ID du salon vocal pour l\'événement (optionnel)' },
      lieu: { type: 'string', description: 'Lieu texte si pas de salon vocal' },
    },
    required: ['nom', 'debut'],
  },
  preview: (a) => `Événement « ${a.nom} » le ${a.debut} (${a.duree_minutes ?? 120} min)`,
  async execute(args, ctx) {
    // Le bot doit avoir CreateEvents et un rôle supérieur à la cible implicite
    const me = ctx.guild.members.me;
    if (!me?.permissions?.has('CreateEvents')) return { error: 'le bot n\'a pas la permission CreateEvents' };
    if (args.salon_vocal_id) {
      const vc = await ctx.guild.channels.fetch(args.salon_vocal_id).catch(() => null);
      if (!vc || vc.type !== 2) return { error: 'salon vocal introuvable ou non vocal' };
      if (!vc.permissionsFor(ctx.member)?.has('ViewChannel')) return { error: 'salon vocal non visible par le demandeur' };
    }
    const start = parseIsoPortoNovo(args.debut);
    if (isNaN(start.getTime())) return { error: 'debut invalide (format ISO 8601)' };
    if (start.getTime() <= Date.now()) return { error: 'la date de début est dans le passé' };
    const duree = Math.min(Math.max(Number(args.duree_minutes) || 120, 15), 10080);

    const isVoice = Boolean(args.salon_vocal_id);
    const ev = await ctx.guild.scheduledEvents.create({
      name:               String(args.nom).slice(0, 100),
      description:        String(args.description || '').slice(0, 1000) || undefined,
      scheduledStartTime: start,
      scheduledEndTime:   new Date(start.getTime() + duree * 60000),
      privacyLevel:       2,
      entityType:         isVoice ? 2 : 3,
      // entityType 2 (vocal) : channel est un champ TOP-LEVEL, pas dans entityMetadata
      channel:            isVoice ? args.salon_vocal_id : undefined,
      entityMetadata:     isVoice ? undefined : { location: String(args.lieu || 'Discord').slice(0, 100) },
    });
    return { summary: `Événement « ${ev.name} » créé le <t:${Math.floor(start.getTime() / 1000)}:F>` };
  },
};
