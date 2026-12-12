const GameSession = require('./models/GameSession');
const GameStat = require('./models/GameStat');
const RSSUpdate = require('./models/RSSUpdate');

class GameRepository {
  async startSession(discordId, gameName) {
    // Fermer toute session déjà ouverte (ex. après redémarrage) avant d'en ouvrir une nouvelle
    const now = Date.now();
    await GameSession.updateMany(
      { discordId, sessionStart: { $ne: null } },
      [{
        $set: {
          duration: { $max: [0, { $floor: { $divide: [{ $subtract: [now, '$sessionStart'] }, 1000] } }] },
          sessionStart: null,
          playedAt: now,
        },
      }]
    );

    await GameSession.create({
      discordId,
      gameName,
      sessionStart: now
    });

    // Mise à jour game_stats
    await GameStat.findOneAndUpdate(
      { gameName },
      { $inc: { sessionCount: 1 }, lastPlayed: now },
      { upsert: true }
    );
  }

  async endSession(discordId, gameName) {
    const session = await GameSession.findOne({
      discordId,
      gameName,
      sessionStart: { $ne: null }
    }).sort({ _id: -1 });

    if (!session) return 0;

    const duration = Math.floor((Date.now() - session.sessionStart) / 1000);
    session.duration = duration;
    session.sessionStart = null;
    session.playedAt = Date.now();
    await session.save();

    return duration;
  }

  /** Temps total par jeu pour un utilisateur. */
  async getUserGameStats(discordId) {
    const results = await GameSession.aggregate([
      { $match: { discordId, sessionStart: null, duration: { $gt: 0 } } },
      { $group: { _id: "$gameName", total_seconds: { $sum: "$duration" } } },
      { $sort: { total_seconds: -1 } }
    ]);

    return results.reduce((acc, r) => {
      acc[r._id] = r.total_seconds;
      return acc;
    }, {});
  }

  /** Stats globales pour le récap — fenêtre réelle sur GameSession. */
  async getRecentGameStats(hours) {
    const threshold = Date.now() - hours * 3600_000;

    // On agrège les sessions TERMINÉES dans la fenêtre (playedAt = moment de fin)
    // + les sessions ACTIVES démarrées dans la fenêtre (sessionStart != null)
    const results = await GameSession.aggregate([
      {
        $match: {
          $or: [
            { sessionStart: null,    duration: { $gt: 0 }, playedAt: { $gte: threshold } },
            { sessionStart: { $ne: null, $gte: threshold } },
          ],
        },
      },
      {
        $group: {
          _id:          '$gameName',
          count:        { $sum: 1 },
          totalSeconds: { $sum: '$duration' },
          lastPlayed:   { $max: '$playedAt' },
        },
      },
      { $sort: { count: -1 } },
    ]);

    return results.reduce((acc, r) => {
      acc[r._id] = {
        count:        r.count,
        totalSeconds: r.totalSeconds,
        lastPlayed:   r.lastPlayed ?? Date.now(),
      };
      return acc;
    }, {});
  }

  async getRSSLastUpdate(gameName) {
    const update = await RSSUpdate.findOne({ gameName });
    return update?.updateTime || 0;
  }

  async setRSSLastUpdate(gameName, time) {
    await RSSUpdate.findOneAndUpdate(
      { gameName },
      { updateTime: time },
      { upsert: true }
    );
  }

  async cleanOrphanSessions() {
    return GameSession.updateMany(
      { sessionStart: { $ne: null } },
      { sessionStart: null, duration: 0 }
    );
  }

  /** Ferme les sessions actives avec une durée réelle au moment de l'arrêt. */
  async closeOpenSessions(now = Date.now()) {
    return GameSession.updateMany(
      { sessionStart: { $ne: null } },
      [{
        $set: {
          duration: { $max: [0, { $floor: { $divide: [{ $subtract: [now, '$sessionStart'] }, 1000] } }] },
          sessionStart: null,
          playedAt: now,
        },
      }]
    );
  }
}

module.exports = new GameRepository();
