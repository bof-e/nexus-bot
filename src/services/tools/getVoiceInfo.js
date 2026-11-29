const VoiceTrackerService = require('../VoiceTrackerService');

module.exports = {
  name: 'getVoiceInfo',
  description: 'Infos vocales : qui est en vocal, avec qui un membre passe du temps, stats vocales (métadonnées uniquement)',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['now', 'user', 'duos', 'stats'], description: 'now = en direct | user = salon d\'un membre | duos = temps cumulé | stats = heures de pointe' },
      userId: { type: 'string', description: 'ID Discord du membre ciblé (défaut : le demandeur)' },
      limit: { type: 'integer', description: 'Nombre de duos (défaut 5)' },
      days: { type: 'integer', description: 'Fenêtre stats en jours (défaut 7)' },
    },
    required: ['mode'],
  },
  execute(args, ctx) {
    return VoiceTrackerService.getVoiceInfo(args.mode, args, ctx);
  },
};
