const SeasonStat = require('./models/SeasonStat');
const User       = require('./models/User');
const Setting    = require('./models/Setting');
const config     = require('../../config');

class SeasonRepository {
  async getCurrentSeason() {
    const s = await Setting.findOne({ key: 'current_season' });
    return parseInt(s?.value || '1', 10);
  }
  async getSeasonStart() {
    const s = await Setting.findOne({ key: 'season_start' });
    return s ? parseInt(s.value, 10) : Date.now();
  }

  _lastSnapshotAt = 0;
  _endingLock = false;

  /** Snapshot XP actuel des users par lots de 500 dans SeasonStat. Throttle 10 min sauf force=true. */
  async snapshot(season, force = false) {
    if (!force && Date.now() - this._lastSnapshotAt < 10 * 60_000) return 0;
    this._lastSnapshotAt = Date.now();
    let total = 0;
    let batch = [];
    const cursor = User.find().select('discordId username xp').lean().cursor({ batchSize: 500 });
    for await (const u of cursor) {
      batch.push({
        updateOne: {
          filter: { season, discordId: u.discordId },
          update: { $set: { username: u.username, xp: u.xp } },
          upsert: true,
        },
      });
      if (batch.length >= 500) {
        await SeasonStat.bulkWrite(batch);
        total += batch.length;
        batch = [];
      }
    }
    if (batch.length) {
      await SeasonStat.bulkWrite(batch);
      total += batch.length;
    }
    return total;
  }

  /**
   * Archive + incrément atomique de saison + reset XP + retrait des rôles de niveau.
   * Idempotent : un double appel simultané ou répété sur la même saison est rejeté.
   */
  async endSeason(season, guild = null) {
    if (this._endingLock) {
      return { alreadyEnded: true, podium: [] };
    }
    this._endingLock = true;
    try {
      // Verrou atomique en base : un seul appel peut passer current_season de `season` à `season + 1`
      const current = await this.getCurrentSeason();
      if (current !== season) {
        return { alreadyEnded: true, podium: [] };
      }

      // 1. Snapshot final avant tout reset
      await this.snapshot(season, true);

      // 2. Incrémenter la saison en premier pour garantir l'idempotence en cas d'échec partiel
      const advanced = await Setting.findOneAndUpdate(
        {
          key: 'current_season',
          $or: [{ value: String(season) }, ...(season === 1 ? [{ value: { $exists: false } }] : [])],
        },
        { $set: { value: String(season + 1) } },
        { new: true }
      );
      if (!advanced && season !== 1) {
        return { alreadyEnded: true, podium: [] };
      }
      if (!advanced && season === 1) {
        try {
          await Setting.create({ key: 'current_season', value: '2' });
        } catch {
          return { alreadyEnded: true, podium: [] };
        }
      }

      await Setting.findOneAndUpdate(
        { key: 'season_start' },
        { value: String(Date.now()) },
        { upsert: true }
      );

      // 3. Attribuer rangs finaux
      const stats = await SeasonStat.find({ season }).sort({ xp: -1 });
      const ops = stats.map((s, i) => ({
        updateOne: { filter: { _id: s._id }, update: { $set: { finalRank: i + 1 } } },
      }));
      if (ops.length) await SeasonStat.bulkWrite(ops);

      // 4. Reset XP de tous les users
      await User.updateMany({}, { $set: { xp: 0 } });

      // 5. Politique de rôles : retirer les rôles de niveau puisque l'XP revient à 0
      if (guild) {
        const levelRoleIds = Object.values(config.roles || {})
          .filter(Boolean)
          .filter(id => [config.roles.rookie, config.roles.veteran, config.roles.legend].includes(id));
        if (levelRoleIds.length) {
          for (const roleId of levelRoleIds) {
            const role = guild.roles.cache.get(roleId);
            if (!role) continue;
            for (const member of role.members.values()) {
              await member.roles.remove(role, `Fin de saison ${season}`).catch(() => {});
            }
          }
        }
      }

      try {
        require('../services/NexusBus').publish('season.ended', {
          guildId: guild?.id || null,
          actors: stats.slice(0, 3).map(s => s.discordId),
          data: { season, nextSeason: season + 1 },
        });
      } catch {}

      return { alreadyEnded: false, podium: stats.slice(0, 3) };
    } finally {
      this._endingLock = false;
    }
  }

  async getLeaderboard(season, limit = 10) {
    return SeasonStat.find({ season }).sort({ xp: -1 }).limit(limit);
  }
  async getUserStat(season, discordId) {
    return SeasonStat.findOne({ season, discordId });
  }
}
module.exports = new SeasonRepository();
