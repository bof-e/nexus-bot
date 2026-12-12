const Clan = require('./models/Clan');
const ClanDailyXP = require('./models/ClanDailyXP');
const logger = require('../utils/logger');

// XP clan par jour accumulée en mémoire, flushée par le cron (1 écriture/min max)
const _dailyXP = new Map(); // `${clanId}:${day}` → xp
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function _dayKey() {
  // Jour à Cotonou (UTC+1)
  return new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
}

class ClanRepository {
  static MAX_MEMBERS = 30;

  async create(ownerId, name, tag, description) {
    return Clan.create({ name, tag: tag.toUpperCase(), ownerId, members: [ownerId], description });
  }
  async findByMember(discordId) { return Clan.findOne({ members: discordId }); }
  async findByName(name) { return Clan.findOne({ name: new RegExp(`^${escapeRegex(name)}$`, 'i') }); }
  async findByTag(tag) { return Clan.findOne({ tag: tag.toUpperCase() }); }
  async findById(clanId) { return Clan.findById(clanId); }
  async findAll() { return Clan.find(); }
  async join(clanId, discordId) {
    return Clan.findByIdAndUpdate(
      clanId, { $addToSet: { members: discordId } }, { new: true }
    );
  }
  async leave(clanId, discordId) {
    return Clan.findByIdAndUpdate(
      clanId, { $pull: { members: discordId } }, { new: true }
    );
  }
  /** Transfert de direction : le nouveau chef doit déjà être membre. */
  async transfer(clanId, fromId, toId) {
    return Clan.findOneAndUpdate(
      { _id: clanId, ownerId: fromId, members: toId },
      { $set: { ownerId: toId } },
      { new: true }
    );
  }
  /** Retire un membre ; si c'était le chef, promeut le premier membre restant. */
  async removeMember(clanId, discordId) {
    const clan = await Clan.findById(clanId);
    if (!clan) return null;
    clan.members = clan.members.filter(id => id !== discordId);
    if (clan.ownerId === discordId) {
      if (clan.members.length) clan.ownerId = clan.members[0];
      else { await clan.deleteOne(); return { dissolved: true, clan }; }
    }
    await clan.save();
    return { dissolved: false, clan };
  }
  async addXP(clanId, amount) {
    // Accumulateur journalier (course des clans) — flush groupé par le cron
    try {
      const key = `${clanId}:${_dayKey()}`;
      _dailyXP.set(key, (_dailyXP.get(key) || 0) + amount);
    } catch {}
    const updated = await Clan.findByIdAndUpdate(clanId, { $inc: { xpTotal: amount } }, { new: true });
    try {
      require('../services/NexusBus').publish('clan.xp', {
        clanIds: [String(clanId)], data: { amount, xpTotal: updated?.xpTotal ?? null },
      });
    } catch {}
    return updated;
  }

  /** Alias camelCase utilisé par la campagne de clans. */
  async addXp(clanId, amount) { return this.addXP(clanId, amount); }

  /** Écrit les deltas du jour en base (appelé par le cron chaque minute). */
  async flushDailyXP() {
    if (!_dailyXP.size) return 0;
    const entries = [..._dailyXP.entries()];
    const expiresAt = new Date(Date.now() + 45 * 24 * 3600_000);
    const ops = entries.map(([key, xp]) => {
      const [clanId, day] = key.split(':');
      return {
        updateOne: {
          filter: { clanId, day },
          update: { $inc: { xp }, $set: { expiresAt } },
          upsert: true,
        },
      };
    });
    try {
      await ClanDailyXP.bulkWrite(ops);
      for (const [key, xp] of entries) {
        const current = _dailyXP.get(key) || 0;
        if (current <= xp) _dailyXP.delete(key);
        else _dailyXP.set(key, current - xp);
      }
      return entries.length;
    } catch (e) {
      logger.warn('[ClanRepo] flushDailyXP : ' + e.message);
      return 0;
    }
  }
  async top(limit = 10) {
    return Clan.find().sort({ xpTotal: -1 }).limit(limit);
  }
  async delete(clanId) { return Clan.findByIdAndDelete(clanId); }
}
module.exports = new ClanRepository();
