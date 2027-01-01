const GameSession = require('./models/GameSession');
const GameStat = require('./models/GameStat');
const RSSUpdate = require('./models/RSSUpdate');

function elapsedSeconds(start, end) {
  const s = Number(start);
  const e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return 0;
  return Math.max(0, Math.floor((e - s) / 1000));
}

class GameRepository {
  /**
   * Démarre une session pour un joueur.
   * Si une session est déjà ouverte pour ce même jeu (redémarrage/reconnexion),
   * elle est reprise au lieu de créer un doublon.
   * @returns {{ session: Object, resumed: boolean }}
   */
  async startSession(discordId, gameName, now = Date.now()) {
    const existing = await GameSession.findOne({
      discordId,
      gameName,
      sessionStart: { $ne: null }
    }).sort({ _id: -1 });

    if (existing) {
      existing.lastSeenAt = now;
      await existing.save();
      return { session: existing, resumed: true, closed: [] };
    }

    // Fermer les sessions ouvertes d'un autre jeu avec leur durée réelle
    // (jamais de remise à zéro silencieuse). Les sessions fermées sont
    // retournées pour que l'appelant puisse créditer leur XP.
    const openOthers = await GameSession.find({
      discordId,
      sessionStart: { $ne: null }
    });
    const closed = [];
    for (const open of openOthers) {
      const result = await this.closeSessionById(open._id, now);
      if (result) closed.push(result);
    }

    const session = await GameSession.create({
      discordId,
      gameName,
      sessionStart: now,
      lastSeenAt: now,
      playedAt: now,
    });

    // Mise à jour game_stats
    await GameStat.findOneAndUpdate(
      { gameName },
      { $inc: { sessionCount: 1 }, lastPlayed: now },
      { upsert: true }
    );

    return { session, resumed: false, closed };
  }

  /**
   * Clôture la session ouverte d'un joueur pour un jeu.
   * @returns {{ duration: number, session: Object } | null}
   *          null si aucune session ouverte (≠ durée réelle de 0s).
   */
  async endSession(discordId, gameName, endAt = Date.now()) {
    const session = await GameSession.findOne({
      discordId,
      gameName,
      sessionStart: { $ne: null }
    }).sort({ _id: -1 });

    if (!session) return null;

    const actualEnd = Math.max(session.sessionStart, endAt);
    const duration = elapsedSeconds(session.sessionStart, actualEnd);
    const updated = await GameSession.findOneAndUpdate(
      { _id: session._id, sessionStart: session.sessionStart },
      {
        $set: {
          duration,
          sessionStart: null,
          playedAt: actualEnd,
          lastSeenAt: actualEnd,
        },
      },
      { new: true }
    );

    if (!updated) return null;
    return { duration, session: updated };
  }

  /** Clôture une session ouverte par son identifiant avec une durée réelle. */
  async closeSessionById(sessionId, endAt = Date.now()) {
    const session = await GameSession.findOne({
      _id: sessionId,
      sessionStart: { $ne: null }
    });
    if (!session) return null;

    const actualEnd = Math.max(session.sessionStart, endAt);
    const duration = elapsedSeconds(session.sessionStart, actualEnd);
    const updated = await GameSession.findOneAndUpdate(
      { _id: session._id, sessionStart: session.sessionStart },
      {
        $set: {
          duration,
          sessionStart: null,
          playedAt: actualEnd,
          lastSeenAt: actualEnd,
        },
      },
      { new: true }
    );

    if (!updated) return null;
    return { duration, session: updated };
  }

  /** Sessions actuellement ouvertes (utilisées pour la réconciliation/heartbeat). */
  async getOpenSessions() {
    return GameSession.find({ sessionStart: { $ne: null } }).sort({ _id: 1 }).lean();
  }

  /** Met à jour le dernier instant où le joueur a été vu en jeu. */
  async touchSession(sessionId, at = Date.now()) {
    return GameSession.updateOne(
      { _id: sessionId, sessionStart: { $ne: null } },
      { $set: { lastSeenAt: at } }
    );
  }

  /** Marque toutes les sessions ouvertes comme vues maintenant (arrêt du bot). */
  async touchOpenSessions(at = Date.now()) {
    return GameSession.updateMany(
      { sessionStart: { $ne: null } },
      { $set: { lastSeenAt: at } }
    );
  }

  /**
   * Réserve atomiquement le crédit XP d'une session.
   * @returns {Object|null} la session si le crédit vient d'être réservé, sinon null.
   */
  async claimSessionXp(sessionId) {
    return GameSession.findOneAndUpdate(
      { _id: sessionId, xpAwarded: { $ne: true } },
      { $set: { xpAwarded: true } },
      { new: true }
    );
  }

  /** Libère la réservation XP si le crédit a échoué (pour permettre un retry). */
  async releaseSessionXp(sessionId) {
    return GameSession.updateOne(
      { _id: sessionId },
      { $set: { xpAwarded: false } }
    );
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

  /**
   * Stats globales pour le récap / top jeux — fenêtre réelle sur GameSession.
   * Inclut les sessions actives (temps écoulé jusqu'à maintenant) et ne
   * compte que le chevauchement réel avec la fenêtre demandée.
   */
  async getRecentGameStats(hours) {
    const now = Date.now();
    const threshold = now - hours * 3600_000;

    const results = await GameSession.aggregate([
      {
        $match: {
          $or: [
            { sessionStart: null, duration: { $gt: 0 }, playedAt: { $gte: threshold } },
            { sessionStart: { $ne: null, $lte: now } },
          ],
        },
      },
      {
        $addFields: {
          // Bornes réelles de la session : pour une session clôturée on
          // reconstruit le début depuis playedAt - duration ; pour une session
          // active la fin est l'instant présent.
          _start: {
            $cond: [
              { $ne: ['$sessionStart', null] },
              '$sessionStart',
              { $subtract: ['$playedAt', { $multiply: ['$duration', 1000] }] },
            ],
          },
          _end: {
            $cond: [
              { $ne: ['$sessionStart', null] },
              now,
              '$playedAt',
            ],
          },
        },
      },
      {
        $addFields: {
          _clampedStart: { $max: ['$_start', threshold] },
          _clampedEnd: { $min: ['$_end', now] },
        },
      },
      { $match: { $expr: { $gt: ['$_clampedEnd', '$_clampedStart'] } } },
      {
        $group: {
          _id:          '$gameName',
          count:        { $sum: 1 },
          totalSeconds: {
            $sum: {
              $floor: {
                $divide: [{ $subtract: ['$_clampedEnd', '$_clampedStart'] }, 1000],
              },
            },
          },
          lastPlayed:   { $max: '$_end' },
        },
      },
      { $sort: { count: -1 } },
    ]);

    return results.reduce((acc, r) => {
      acc[r._id] = {
        count:        r.count,
        totalSeconds: r.totalSeconds,
        lastPlayed:   r.lastPlayed ?? now,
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
}

module.exports = new GameRepository();
