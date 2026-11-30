const Rivalry = require('../database/models/Rivalry');

function pairKey(a, b) {
  return a < b ? { userA: a, userB: b, aIsA: true } : { userA: b, userB: a, aIsA: false };
}

/** Enregistre un affrontement (tribunal, duel…). winnerId peut être null (égalité). */
async function recordMatch(guildId, player1Id, player2Id, winnerId, source = 'duel') {
  if (!player1Id || !player2Id || player1Id === player2Id) return null;
  const { userA, userB, aIsA } = pairKey(player1Id, player2Id);
  const winnerIsA = winnerId === userA;
  const draw = !winnerId;

  const r = await Rivalry.findOneAndUpdate(
    { guildId, userA, userB },
    [{
      $set: {
        encounters: { $add: ['$encounters', 1] },
        lastAt: Date.now(),
        // Série : le même gagnant que la série en cours la prolonge, sinon repart à 1
        series: draw ? '$series' : (winnerIsA ? 'A' : 'B'),
        seriesCount: draw ? '$seriesCount' : {
          $cond: [
            { $eq: [{ $ifNull: ['$series', null] }, winnerIsA ? 'A' : 'B'] },
            { $add: ['$seriesCount', 1] },
            1,
          ],
        },
        winsA: { $add: ['$winsA', winnerIsA && !draw ? 1 : 0] },
        winsB: { $add: ['$winsB', !winnerIsA && !draw ? 1 : 0] },
      },
    }],
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).catch(() => null);
  return r;
}

async function getRivalry(guildId, userId, otherId) {
  const { userA, userB } = pairKey(userId, otherId);
  return Rivalry.findOne({ guildId, userA, userB }).lean();
}

async function optOut(guildId, userId, otherId, value) {
  const { userA, userB } = pairKey(userId, otherId);
  const r = await Rivalry.findOneAndUpdate(
    { guildId, userA, userB },
    value ? { $addToSet: { optOut: userId } } : { $pull: { optOut: userId } },
    { upsert: true, new: true }
  ).catch(() => null);
  return r;
}

/** rivalités actives d'un membre (ni lui ni l'autre n'a opt-out) */
async function listFor(guildId, userId) {
  const docs = await Rivalry.find({
    guildId, $or: [{ userA: userId }, { userB: userId }],
    optOut: { $ne: userId },
  }).sort({ encounters: -1 }).limit(10).lean().catch(() => []);
  return docs.filter(d => !d.optOut.includes(userId));
}

module.exports = { recordMatch, getRivalry, optOut, listFor };
