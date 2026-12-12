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

  /** Achat de parts. Retourne { success, cost, newBalance, price }. */
  async buy(discordId, emojiId, shares, UserRepository) {
    const stock = await EmojiStock.findOne({ emojiId });
    if (!stock) return { success: false, error: 'emoji_unknown' };

    const cost   = stock.price * shares;
    const result = await UserRepository.spendCoins(discordId, cost);
    if (!result.success) return { success: false, error: 'insufficient_coins', balance: result.balance, cost };

    // Mise à jour de la position
    await EmojiPosition.findOneAndUpdate(
      { discordId, emojiId },
      { $setOnInsert: { shares: 0, avgPrice: 0 } },
      { upsert: true }
    );
    const pos = await EmojiPosition.findOne({ discordId, emojiId });
    const totalShares   = (pos?.shares ?? 0) + shares;
    const newAvgPrice   = (((pos?.shares ?? 0) * (pos?.avgPrice ?? 0)) + cost) / totalShares;
    await EmojiPosition.updateOne({ discordId, emojiId }, { shares: totalShares, avgPrice: Math.round(newAvgPrice) });

    // Impact de marché : l'achat fait monter le prix pour les prochains acheteurs
    const newPrice = this._priceAfterBuy(stock.price, shares);
    if (newPrice !== stock.price) {
      const history = [...(stock.history || []), stock.price].slice(-24);
      await EmojiStock.updateOne({ emojiId }, { price: newPrice, history }).catch(() => {});
    }

    return { success: true, cost, newBalance: result.balance, price: stock.price, newPrice };
  }

  /** Vente de parts. Retourne { success, gained, price, newPrice }. */
  async sell(discordId, emojiId, shares, UserRepository) {
    const stock = await EmojiStock.findOne({ emojiId });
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
    if (newShares <= 0) await EmojiPosition.deleteOne({ _id: pos._id, shares: 0 });
    await UserRepository.addCoins(discordId, gained);

    // Impact de marché : la vente fait baisser le prix
    const newPrice = this._priceAfterSell(stock.price, shares);
    if (newPrice !== stock.price) {
      const history = [...(stock.history || []), stock.price].slice(-24);
      await EmojiStock.updateOne({ emojiId }, { price: newPrice, history }).catch(() => {});
    }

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
