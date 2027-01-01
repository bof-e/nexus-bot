const User = require('./models/User');
const Setting = require('./models/Setting');
const { portoNovoDateKey } = require('../utils/dateTime');

const _settingCache = new Map(); // key -> { value, at }

class UserRepository {
  /** Retourne ou crée un utilisateur (atomique — gère les race conditions). */
  async findOrCreate(discordId, username) {
    let user = await User.findOne({ discordId });
    if (user) {
      if (user.username !== username && username) {
        user.username = username;
        await user.save();
      }
      return user;
    }
    try {
      user = new User({ discordId, username });
      await user.save();
      return user;
    } catch (err) {
      // Race condition : un autre appel concurrent a créé l'utilisateur en premier
      // L'index unique sur discordId lève une erreur — on relit simplement le doc.
      return User.findOne({ discordId });
    }
  }

  async findById(discordId) {
    return User.findOne({ discordId });
  }

  // BUG FIX: méthode manquante — sond.js accédait directement au modèle User
  // pour incrémenter voteCount, contournant la couche repository.
  async incrementVoteCount(discordId) {
    return User.findOneAndUpdate(
      { discordId },
      { $inc: { voteCount: 1 } },
      { new: true }
    );
  }

  // BUG FIX: méthode manquante — duel.js a besoin du nombre de duels gagnés
  async incrementDuelWins(discordId) {
    return User.findOneAndUpdate(
      { discordId },
      { $inc: { duelWins: 1 } },
      { new: true }
    );
  }

  async addXP(discordId, amount) {
    const user = await User.findOneAndUpdate(
      { discordId },
      { $inc: { xp: amount } },
      { new: true }
    );
    return user?.xp;
  }

  async updateDailyStreak(discordId, streak, lastDaily) {
    await User.updateOne(
      { discordId },
      { dailyStreak: streak, lastDaily }
    );
  }

  async claimDailyIfAvailable(discordId, now, cooldownMs) {
    return User.findOneAndUpdate(
      { discordId, lastDaily: { $lte: now - cooldownMs } },
      { $set: { lastDaily: now } },
      { new: false }
    );
  }

  async claimMessageXPCooldown(discordId, now, cooldownMs) {
    return User.findOneAndUpdate(
      { discordId, lastMessageXP: { $lte: now - cooldownMs } },
      { $set: { lastMessageXP: now } },
      { new: false }
    );
  }

  async claimWorkCooldown(discordId, now, cooldownMs) {
    return User.findOneAndUpdate(
      { discordId, lastWork: { $lte: now - cooldownMs } },
      { $set: { lastWork: now } },
      { new: false }
    );
  }

  async updateLastMessageXP(discordId, timestamp) {
    // Garde l'horodatage précédent ; si le silence dépassait 7 j, on marque le retour
    const prev = await User.findOne({ discordId }).select('lastMessageXP').lean();
    const gapDays = prev?.lastMessageXP ? (timestamp - prev.lastMessageXP) / 86400_000 : 0;
    const returned = gapDays >= 7 ? { returnedAt: timestamp, returnedAfterDays: Math.round(gapDays) } : {};
    await User.updateOne(
      { discordId },
      { lastMessageXP: timestamp, ...(prev?.lastMessageXP ? { lastMessageXPBefore: prev.lastMessageXP } : {}), ...returned }
    );
  }

  async addCoins(discordId, amount, username = null) {
    const user = await User.findOneAndUpdate(
      { discordId },
      {
        $inc: { coins: amount },
        $setOnInsert: { username: username || 'Joueur' },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return user?.coins ?? 0;
  }

  /** Virement avec plafond quotidien, taxe (5 %) et compensation si le crédit échoue. */
  async transferCoins(senderId, recipientId, amount, recipientUsername, { dailyLimit = 2000, taxRate = 0.05 } = {}) {
    const today = portoNovoDateKey();
    const sender = await User.findOne({ discordId: senderId }).select('transferDay transferAmountDay coins').lean();
    if (!sender) return { success: false, balance: 0 };

    if (sender.transferDay !== today) {
      await User.updateOne(
        { discordId: senderId, transferDay: sender.transferDay },
        { $set: { transferDay: today, transferAmountDay: 0 } }
      );
    }

    // Réservation atomique du quota journalier avant débit
    const reserved = await User.findOneAndUpdate(
      { discordId: senderId, transferDay: today, transferAmountDay: { $lte: dailyLimit - amount } },
      { $inc: { transferAmountDay: amount } },
      { new: true }
    );
    if (!reserved) {
      const fresh = await User.findOne({ discordId: senderId }).select('transferDay transferAmountDay').lean();
      const usedToday = fresh?.transferDay === today ? (fresh.transferAmountDay || 0) : 0;
      return {
        success: false,
        reason: 'daily_limit',
        remainingLimit: Math.max(0, dailyLimit - usedToday),
        dailyLimit,
      };
    }

    await this.findOrCreate(recipientId, recipientUsername);
    const debit = await this.spendCoins(senderId, amount);
    if (!debit.success) {
      await User.updateOne({ discordId: senderId, transferDay: today }, { $inc: { transferAmountDay: -amount } }).catch(() => {});
      return debit;
    }

    const tax = amount >= 20 ? Math.floor(amount * taxRate) : 0;
    const netAmount = amount - tax;

    try {
      const balance = await this.addCoins(recipientId, netAmount, recipientUsername);
      return { success: true, senderBalance: debit.balance, recipientBalance: balance, netAmount, tax };
    } catch (error) {
      await User.updateOne({ discordId: senderId, transferDay: today }, { $inc: { transferAmountDay: -amount } }).catch(() => {});
      try { await this.addCoins(senderId, amount); } catch (refundError) {
        error.refundError = refundError;
      }
      return { success: false, balance: debit.balance, error };
    }
  }

  async spendCoins(discordId, amount) {
    const user = await User.findOne({ discordId });
    if (!user || (user.coins ?? 0) < amount) return { success: false, balance: user?.coins ?? 0 };
    const updated = await User.findOneAndUpdate(
      { discordId, coins: { $gte: amount } },
      { $inc: { coins: -amount } },
      { new: true }
    );
    if (!updated) return { success: false, balance: user.coins };
    return { success: true, balance: updated.coins };
  }

  // BUG FIX: recordDuelWin n'incrémente QUE duelStreak.
  // duelWins est géré séparément par incrementDuelWins() dans duel.js
  // pour pouvoir lire le total mis à jour et déclencher le badge champion.
  async recordDuelWin(discordId) {
    const user = await User.findOneAndUpdate(
      { discordId },
      { $inc: { duelStreak: 1 } },
      { new: true, upsert: true }
    );
    return user?.duelStreak ?? 1;
  }

  async resetDuelStreak(discordId) {
    await User.updateOne({ discordId }, { duelStreak: 0 });
  }

  async addReputation(discordId, amount = 1) {
    const user = await User.findOneAndUpdate(
      { discordId },
      { $inc: { reputation: amount } },
      { new: true, upsert: true }
    );
    return user?.reputation ?? 0;
  }

  async topByXP(limit = 10) {
    return User.find().sort({ xp: -1 }).limit(limit);
  }

  async getUserRank(discordId) {
    const user = await User.findOne({ discordId });
    if (!user) return null;
    const count = await User.countDocuments({ xp: { $gt: user.xp } });
    return count + 1;
  }

  async getSetting(key) {
    const setting = await Setting.findOne({ key });
    const value = setting?.value;
    _settingCache.set(key, { value, at: Date.now() });
    return value;
  }

  async getSettingCached(key, ttlMs = 30_000) {
    const hit = _settingCache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    return this.getSetting(key);
  }

  async setSetting(key, value) {
    const str = String(value);
    await Setting.findOneAndUpdate(
      { key },
      { value: str },
      { upsert: true }
    );
    _settingCache.set(key, { value: str, at: Date.now() });
  }
}

module.exports = new UserRepository();
