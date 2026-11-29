const UserRepository = require('../../database/UserRepository');
const { levelFromXP, xpForNextLevel } = require('../../utils/levelCalc');

module.exports = {
  name: 'getProfile',
  description: 'Profil Discord d\'un membre : niveau, XP, coins, réputation, streak daily',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      userId: { type: 'string', description: 'ID Discord du membre (défaut : le demandeur)' },
    },
  },
  async execute(args, ctx) {
    const id = args.userId || ctx.discordId;
    const user = await UserRepository.findById(id)
      || await UserRepository.findOrCreate(id, ctx.user?.username || 'inconnu').catch(() => null);
    if (!user) return { error: 'membre sans données' };
    const level = levelFromXP(user.xp || 0);
    return {
      discordId: id,
      username: user.username,
      level,
      xp: user.xp || 0,
      xpNextLevel: xpForNextLevel(level),
      coins: user.coins ?? 0,
      reputation: user.reputation ?? 0,
      dailyStreak: user.dailyStreak ?? 0,
    };
  },
};
