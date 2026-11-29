const UserRepository = require('../../database/UserRepository');
const ClanRepository = require('../../database/ClanRepository');
const SeasonRepository = require('../../database/SeasonRepository');
const { levelFromXP } = require('../../utils/levelCalc');

module.exports = {
  name: 'getLeaderboard',
  description: 'Classements du serveur : XP, clans, saison',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['xp', 'clans', 'season'], description: 'Type de classement' },
      limit: { type: 'integer', description: 'Nombre d\'entrées (défaut 5)' },
    },
    required: ['type'],
  },
  async execute(args) {
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
    if (args.type === 'xp') {
      const top = await UserRepository.topByXP(limit);
      return top.map((u, i) => ({ rang: i + 1, pseudo: u.username, xp: u.xp, niveau: levelFromXP(u.xp) }));
    }
    if (args.type === 'clans') {
      const clans = await ClanRepository.top(limit);
      return clans.map((c, i) => ({ rang: i + 1, tag: c.tag, nom: c.name, xpTotal: c.xpTotal, membres: c.members?.length ?? 0 }));
    }
    if (args.type === 'season') {
      const season = await SeasonRepository.getCurrentSeason();
      const top = await SeasonRepository.getLeaderboard(season, limit);
      return { saison: season, podium: top.map((e, i) => ({ rang: i + 1, pseudo: e.username, xp: e.xp })) };
    }
    return { error: 'type inconnu' };
  },
};
