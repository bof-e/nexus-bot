const MissionRepository = require('../../database/MissionRepository');

module.exports = {
  name: 'getMissions',
  description: 'Missions quotidiennes et hebdomadaires d\'un membre avec progression',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      userId: { type: 'string', description: 'ID Discord du membre (défaut : le demandeur)' },
    },
  },
  async execute(args, ctx) {
    const missions = await MissionRepository.getUserMissions(args.userId || ctx.discordId);
    return missions.map(m => ({
      nom: m.name, type: m.type, progression: `${m.progress}/${m.goal}`, terminee: !!m.completed,
    }));
  },
};
