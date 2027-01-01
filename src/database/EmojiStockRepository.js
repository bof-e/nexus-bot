const EmojiStock    = require('./models/EmojiStock');
const EmojiPosition = require('./models/EmojiPosition');

// ─── Paramètres du marché ────────────────────────────────────────────────────
const PRICE_MIN  = 10;
const PRICE_MAX  = 10000;
const BASE_PRICE = 100;
const SUPPLY     = 1000;   // nombre de parts en circulation par emoji

// Impact d'un trade : échanger 1 % du float fait bouger le prix de 0.5 %.
// Acheter 100 parts (10 % du float) → +5 % ; vendre la même quantité → −5 %.
const TRADE_IMPACT = 0.5;

// Dérive quotidienne : le prix revient de 15 % vers sa cible d'équilibre,
// qui dépend de l'usage réel (demande) des dernières 24 h.
const MEAN_REVERSION  = 0.15;
const USAGE_PREMIUM   = 0.01;  // +1 % de prime par usage journalier
const USAGE_PREMIUM_MAX = 1.0; // prime plafonnée à +100 % de BASE_PRICE

const clamp = p => Math.max(PRICE_MIN, Math.min(PRICE_MAX, Math.round(p)));

class EmojiStockRepository {

  /**
   * Enregistre un usage d'emoji (signal de demande pour la dérive quotidienne).
   * L'usage ne touche PAS au prix directement : sinon le spam de messages
   * suffirait à manipuler le marché. Seuls les trades font bouger le prix.
   */
  async recordUsage(emojiId, emojiName, count = 1) {
    await EmojiStock.findOneAndUpdate(
      { emojiId },
      {
        $setOnInsert: { price: BASE_PRICE, supply: SUPPLY },
        $inc: { usageCount: count, usageTotal: count },
        $set: { updatedAt: new Date(), name: emojiName },
      },
      { upsert: true }
    );
  }

  /** Prix après un achat de `shares` parts : la demande pousse le prix vers le haut. */
  _priceAfterBuy(price, shares) {
    return clamp(price * (1 + TRADE_IMPACT * (shares / SUPPLY)));
  }

  /** Prix après une vente de `shares` parts : l'offre pousse le prix vers le bas. */
  _priceAfterSell(price, shares) {
    return clamp(price * (1 - TRADE_IMPACT * (shares / SUPPLY)));
  }

  /**
   * Réinitialisation quotidienne : chaque emoji dérive de MEAN_REVERSION vers
   * sa cible d'équilibre. La cible monte avec l'usage (demande réelle) et ne
   * dépasse jamais BASE_PRICE * (1 + USAGE_PREMIUM_MAX). Les emojis ignorés
   * reviennent doucement vers BASE_PRICE — plus de prime gratuite.
   */
  async dailyReset() {
    const stocks = await EmojiStock.find();
    for (const s of stocks) {
      const premium   = Math.min(USAGE_PREMIUM_MAX, (s.usageCount || 0) * USAGE_PREMIUM);
      const target    = clamp(BASE_PRICE * (1 + premium));
      const drift     = (target - s.price) * MEAN_REVERSION;
      const newPrice  = clamp(s.price + drift);
      const history   = [...(s.history || []), s.price].slice(-24);

      await EmojiStock.updateOne(
        { emojiId: s.emojiId },
        { usageCount: 0, price: newPrice, history }
      );
    }
    return stocks.length;
  }

  /** Met à jour le prix du marché de façon atomique (optimistic retry) pour ne pas perdre d'impact concurrent. */
  async _applyPriceImpact(emojiId, direction, shares) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await EmojiStock.findOne({ emojiId }).lean();
      if (!current) return null;
      const nextPrice = direction === 'buy'
        ? this._priceAfterBuy(current.price, shares)
        : this._priceAfterSell(current.price, shares);
      if (nextPrice === current.price) return nextPrice;

      const updated = await EmojiStock.findOneAndUpdate(
        { emojiId, price: current.price },
        {
          $set: { price: nextPrice, updatedAt: new Date() },
          $push: { history: { $each: [current.price], $slice: -24 } },
        },
        { new: true }
      );
      if (updated) return updated.price;
    }
    return null;
  }

  /** Achat de parts (atomique sur la position et le prix). Retourne { success, cost, newBalance, price, newPrice }. */
  async buy(discordId, emojiId, shares, UserRepository) {
    const stock = await EmojiStock.findOne({ emojiId }).lean();
    if (!stock) return { success: false, error: 'emoji_unknown' };

    const cost   = stock.price * shares;
    const result = await UserRepository.spendCoins(discordId, cost);
    if (!result.success) return { success: false, error: 'insufficient_coins', balance: result.balance, cost };

    // Mise à jour atomique de la position (optimistic locking + upsert initial)
    let posUpdated = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await EmojiPosition.findOne({ discordId, emojiId }).lean();
      if (!existing) {
        try {
          await EmojiPosition.create({ discordId, emojiId, shares, avgPrice: stock.price });
          posUpdated = true;
          break;
        } catch (err) {
          if (err?.code === 11000) continue; // insertion concurrente -> réessayer en update
          throw err;
        }
      }
      const totalShares = existing.shares + shares;
      const newAvgPrice = Math.round(((existing.shares * existing.avgPrice) + cost) / totalShares);
      const updated = await EmojiPosition.findOneAndUpdate(
        { _id: existing._id, shares: existing.shares, avgPrice: existing.avgPrice },
        { $set: { shares: totalShares, avgPrice: newAvgPrice } },
        { new: true }
      );
      if (updated) {
        posUpdated = true;
        break;
      }
    }
    if (!posUpdated) {
      await EmojiPosition.updateOne(
        { discordId, emojiId },
        { $inc: { shares }, $setOnInsert: { avgPrice: stock.price } },
        { upsert: true }
      );
    }

    // Impact de marché atomique : l'achat fait monter le prix pour les prochains acheteurs
    const newPrice = (await this._applyPriceImpact(emojiId, 'buy', shares).catch(() => null)) ?? stock.price;

    return { success: true, cost, newBalance: result.balance, price: stock.price, newPrice };
  }

  /** Vente de parts (atomique sur la position et le prix). Retourne { success, gained, price, newPrice }. */
  async sell(discordId, emojiId, shares, UserRepository) {
    const stock = await EmojiStock.findOne({ emojiId }).lean();
    if (!stock) return { success: false, error: 'emoji_unknown' };
    const pos = await EmojiPosition.findOneAndUpdate(
      { discordId, emojiId, shares: { $gte: shares } },
      { $inc: { shares: -shares } },
      { new: false }
    );
    if (!pos) {
      const current = await EmojiPosition.findOne({ discordId, emojiId }).lean();
      return { success: false, error: 'insufficient_shares', owned: current?.shares ?? 0 };
    }

    const gained   = stock.price * shares;
    const newShares = pos.shares - shares;
    if (newShares <= 0) await EmojiPosition.deleteOne({ _id: pos._id, shares: { $lte: 0 } });
    await UserRepository.addCoins(discordId, gained);

    // Impact de marché atomique : la vente fait baisser le prix
    const newPrice = (await this._applyPriceImpact(emojiId, 'sell', shares).catch(() => null)) ?? stock.price;

    return { success: true, gained, price: stock.price, newPrice, profit: gained - (pos.avgPrice * shares) };
  }

  async getStock(emojiId)    { return EmojiStock.findOne({ emojiId }); }
  async getTopStocks(n = 10) { return EmojiStock.find().sort({ price: -1 }).limit(n); }
  async getPortfolio(discordId) {
    const positions = await EmojiPosition.find({ discordId, shares: { $gt: 0 } });
    const result = [];
    for (const pos of positions) {
      const stock = await EmojiStock.findOne({ emojiId: pos.emojiId });
      if (!stock) continue;
      const value  = stock.price * pos.shares;
      const profit = value - (pos.avgPrice * pos.shares);
      result.push({ ...pos.toObject(), stock, value, profit });
    }
    return result.sort((a, b) => b.value - a.value);
  }
}

module.exports = new EmojiStockRepository();
