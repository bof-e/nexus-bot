const InitiativeLog = require('./models/InitiativeLog');
const InitiativeStat = require('./models/InitiativeStat');
const User = require('./models/User');
const config = require('../../config');

// Porto-Novo est en UTC+1 sans heure d'été : le début du jour local est 23:00 UTC.
const dayStartMs = (now = Date.now()) => {
  const local = new Date(now + 3600_000);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 3600_000;
};

class InitiativeRepository {
  /** Réservation atomique : null si la clé est déjà prise (index unique). */
  async reserve({ guildId, type, family, dedupeKey, facts = {}, action = '', channelId = null, namedUsers = [], score = 0, scoreParts = {}, status = 'scheduled', scheduledFor = 0, silenceReason = '' }) {
    try {
      return await InitiativeLog.create({
        guildId, type, family, dedupeKey, facts, action, channelId,
        namedUsers, score, scoreParts, status, scheduledFor, silenceReason,
        expiresAt: new Date(Date.now() + 60 * 86400_000),
      });
    } catch (e) {
      if (e?.code === 11000) return null; // doublon → quelqu'un d'autre l'a prise
      throw e;
    }
  }

  async findById(id) { return InitiativeLog.findById(id).lean(); }

  async markStatus(id, status, extra = {}) {
    return InitiativeLog.findByIdAndUpdate(id, { $set: { status, ...extra } }, { new: true }).lean();
  }

  /** Clés déjà prises par une initiative active ou effectivement envoyée. */
  async reservedDedupeKeys(dedupeKeys) {
    if (!dedupeKeys?.length) return new Set();
    const docs = await InitiativeLog.find({
      dedupeKey: { $in: dedupeKeys },
      status: { $in: ['scheduled', 'sent', 'shadow'] },
    }).select('dedupeKey').lean();
    return new Set(docs.map(doc => doc.dedupeKey));
  }

  /** Initiatives publiques envoyées aujourd'hui (plafond journalier). */
  async sentToday(guildId) {
    const start = dayStartMs();
    return InitiativeLog.countDocuments({ guildId, status: 'sent', sentAt: { $gte: start } });
  }

  async sentLastHour(guildId) {
    return InitiativeLog.countDocuments({ guildId, status: 'sent', sentAt: { $gte: Date.now() - 3600_000 } });
  }

  /** Dernière initiative envoyée (toutes statues confondues récentes). */
  async lastSentAt(guildId) {
    const doc = await InitiativeLog.findOne({ guildId, status: 'sent' }).sort({ sentAt: -1 }).select('sentAt').lean();
    return doc?.sentAt || 0;
  }

  /** Dernier envoi dans un salon donné. */
  async lastSentInChannel(channelId) {
    const doc = await InitiativeLog.findOne({ channelId, status: 'sent' }).sort({ sentAt: -1 }).select('sentAt').lean();
    return doc?.sentAt || 0;
  }

  /** Initiaitives envoyées ces 24 h / 7 j (pour la nouveauté et les plafonds nominaux). */
  async sentSince(guildId, sinceMs) {
    return InitiativeLog.find({ guildId, status: 'sent', sentAt: { $gte: sinceMs } })
      .select('type namedUsers channelId sentAt').lean();
  }

  /** Planifiées arrivées à échéance. */
  async dueScheduled() {
    return InitiativeLog.find({ status: 'scheduled', scheduledFor: { $lte: Date.now() } }).lean();
  }

  /** Envoyées il y a plus de `delayMs` sans outcome → à mesurer. */
  async sentAwaitingOutcome(delayMs) {
    return InitiativeLog.find({ status: 'sent', outcome: null, sentAt: { $lte: Date.now() - delayMs } })
      .select('guildId messageId channelId sentAt type').lean();
  }

  async saveOutcome(id, outcome) {
    return InitiativeLog.findByIdAndUpdate(id, { $set: { outcome } }, { new: true }).lean();
  }

  /** Trésorerie du jour : coins/XP déjà dépensés par des actions 'reward'. */
  async treasuryToday(guildId) {
    const start = dayStartMs();
    const rows = await InitiativeLog.aggregate([
      { $match: { guildId, sentAt: { $gte: start } } },
      { $group: { _id: null, coins: { $sum: '$treasury.coins' }, xp: { $sum: '$treasury.xp' } } },
    ]);
    return rows[0] || { coins: 0, xp: 0 };
  }

  /** Combien de fois un membre a été nommé (24 h / 7 j). */
  async namedCount(discordId, sinceMs) {
    return InitiativeLog.countDocuments({ status: 'sent', namedUsers: discordId, sentAt: { $gte: sinceMs } });
  }

  /** Initiaitives ignorées d'affilée (outcome < 0.2) → fatigue. */
  async recentOutcomes(guildId, limit = 2) {
    const docs = await InitiativeLog.find({ guildId, status: 'sent', 'outcome.score': { $exists: true } })
      .sort({ sentAt: -1 }).limit(limit).select('outcome').lean();
    return docs.map(d => d.outcome?.score ?? 0.5);
  }

  /** Dernières initiatives envoyées (texte) pour l'anti-répétition IA. */
  async recentSentTexts(guildId, limit = 2) {
    const docs = await InitiativeLog.find({ guildId, status: 'sent' })
      .sort({ sentAt: -1 }).limit(limit).select('facts').lean();
    return docs.map(d => d.facts?.text || '').filter(Boolean);
  }

  /** Quasi-occasions journalisées aujourd'hui (plafond 200/jour). */
  async consideredToday(guildId) {
    const start = dayStartMs();
    return InitiativeLog.countDocuments({ guildId, status: 'considered', createdAt: { $gte: new Date(start) } });
  }

  // ── InitiativeStat (adaptation, phase 4) ──────────────────────────────
  async getStat(key) {
    return InitiativeStat.findOne({ key }).lean();
  }

  async weightOf(type, channelId) {
    let w = 1;
    const t = await this.getStat(`type:${type}`);
    const c = channelId ? await this.getStat(`channel:${channelId}`) : null;
    if (t) w *= t.weight;
    if (c) w *= c.weight;
    return Math.min(1.5, Math.max(0.3, w));
  }

  /** EWMA des poids après mesure d'un outcome (borné 0.3..1.5). */
  async adaptStat(key, outcomeScore) {
    const alpha = 0.2;
    const doc = await InitiativeStat.findOneAndUpdate(
      { key },
      { $inc: { n: 1 }, $set: { updatedAt: new Date() } },
      { upsert: true, new: true }
    );
    const target = outcomeScore >= 0.5 ? 1.2 : outcomeScore >= 0.2 ? 1.0 : 0.3; // <0.2 → poids minimal (suspension possible)
    const w = Math.min(1.5, Math.max(0.3, (doc.weight || 1) * (1 - alpha) + target * alpha));
    const ewma = (doc.ewmaOutcome || 0.5) * (1 - alpha) + outcomeScore * alpha;
    await InitiativeStat.updateOne({ key }, { $set: { weight: w, ewmaOutcome: ewma } });
    return w;
  }

  /** Types suspendus : poids < 0.4 pendant au plus 14 j ; au-delà de 14 j ils sont réactivés. */
  async suspendedTypes() {
    const cutoff = new Date(Date.now() - 14 * 86400_000);
    // Réactivation périodique après 14 jours de pause pour éviter une suspension définitive
    await InitiativeStat.updateMany(
      { key: /^type:/, weight: { $lt: 0.4 }, updatedAt: { $lt: cutoff } },
      { $set: { weight: 0.6, updatedAt: new Date() } }
    ).catch(() => {});
    const docs = await InitiativeStat.find({ key: /^type:/, weight: { $lt: 0.4 }, updatedAt: { $gte: cutoff } }).lean();
    return new Set(docs.map(d => d.key.slice(5)));
  }

  // ── Ciblage nominatif ─────────────────────────────────────────────────
  /** Retire les opt-out (initiative + vocal pour les cibles issues du vocal). */
  async filterTargets(userIds, { excludeVoiceOptOut = false } = {}) {
    if (!userIds?.length) return [];
    const filters = [{ initiativeOptOut: { $ne: true } }];
    if (excludeVoiceOptOut) filters.push({ voiceTrackingOptOut: { $ne: true } });
    const users = await User.find({ discordId: { $in: userIds }, $and: filters }).select('discordId').lean();
    const ok = new Set(users.map(u => u.discordId));
    return userIds.filter(id => ok.has(id));
  }

  /** Au plus N noms par initiative, dans les plafonds 24 h / 7 j. */
  async allowedNamed(userIds, guildId) {
    const ok = [];
    for (const id of userIds.slice(0, config.initiative.maxNamedPerInitiative)) {
      const [d, w] = await Promise.all([
        this.namedCount(id, Date.now() - 86400_000),
        this.namedCount(id, Date.now() - 7 * 86400_000),
      ]);
      if (d < config.initiative.namedPerDay && w < config.initiative.namedPerWeek) ok.push(id);
    }
    return ok;
  }

  /** Message « ne plus me cibler » : opération idempotente, jamais un toggle. */
  async optOut(discordId) {
    const u = await User.findOneAndUpdate(
      { discordId },
      { $set: { initiativeOptOut: true } },
      { new: true, upsert: true }
    );
    return u?.initiativeOptOut === true;
  }

  /** État pour /ai statut. */
  async status(guildId) {
    const start = dayStartMs();
    const [sentToday, shadowToday, lastSilences] = await Promise.all([
      InitiativeLog.countDocuments({ guildId, status: 'sent', sentAt: { $gte: start } }),
      InitiativeLog.countDocuments({ guildId, status: 'shadow', createdAt: { $gte: new Date(start) } }),
      InitiativeLog.find({ guildId, status: 'skipped' }).sort({ createdAt: -1 }).limit(3)
        .select('silenceReason type score').lean(),
    ]);
    return { sentToday, shadowToday, lastSilences };
  }
}

module.exports = new InitiativeRepository();
