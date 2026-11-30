const Rivalry = require('../database/models/Rivalry');

function pairKey(a, b) {
  return a < b ? { userA: a, userB: b, aIsA: true } : { userA: b, userB: a, aIsA: false };
}

/** Enregistre un affrontement (tribunal, duel…). winnerId peut être null (égalité). */
async function recordMatch(guildId, player1Id, player2Id, winnerId, source = 'duel') {
  if (!player1Id || !player2Id || player1Id === player2Id || !guildId) return null;
  const { userA, userB } = pairKey(player1Id, player2Id);
  const winnerIsA = winnerId === userA;
  const draw = !winnerId;

  // Lecture-modification-écriture simple : faible contention, pas de pipeline
  // d'agrégation (qui échouerait à l'insert sur des champs absents).
  const r = await Rivalry.findOne({ guildId, userA, userB }).catch(() => null);
  if (!r) {
    return Rivalry.create({
      guildId, userA, userB,
      winsA: winnerIsA ? 1 : 0,
      winsB: !winnerIsA && !draw ? 1 : 0,
      encounters: 1,
      series: draw ? null : (winnerIsA ? 'A' : 'B'),
      seriesCount: draw ? 0 : 1,
      lastAt: Date.now(),
    }).catch(() => null);
  }
  r.encounters += 1;
  r.lastAt = Date.now();
  if (!draw) {
    const side = winnerIsA ? 'A' : 'B';
    if (r.series === side) r.seriesCount += 1;
    else { r.series = side; r.seriesCount = 1; }
    if (winnerIsA) r.winsA += 1; else r.winsB += 1;
  }
  await r.save().catch(() => null);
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

/** rivalités actives d'un membre (ni lui ni le rival n'a opt-out) */
async function listFor(guildId, userId) {
  const docs = await Rivalry.find({
    guildId, $or: [{ userA: userId }, { userB: userId }],
  }).sort({ encounters: -1 }).limit(20).lean().catch(() => []);
  return docs
    .map(d => ({ ...d, otherId: d.userA === userId ? d.userB : d.userA }))
    .filter(d => !d.optOut.includes(userId) && !d.optOut.includes(d.otherId))
    .slice(0, 10);
}

module.exports = { recordMatch, getRivalry, optOut, listFor };
