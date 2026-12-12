const EmojiStock    = require('./models/EmojiStock');
const EmojiPosition = require('./models/EmojiPosition');

// Prix min/max pour éviter les dérives totales
const PRICE_MIN  = 10;
const PRICE_MAX  = 10000;
const BASE_PRICE = 100;

class EmojiStockRepository {

  /** Enregistre un usage d'emoji et recalcule le prix. */
  async recordUsage(emojiId, emojiName, count = 1) {
    const stock = await EmojiStock.findOneAndUpdate(
      { emojiId },
      {
        $setOnInsert: { price: BASE_PRICE, supply: 1000 },
        $inc: { usageCount: count, usageTotal: count },
        $set: { updatedAt: new Date(), name: emojiName },
      },
      { upsert: true, new: true }
    );
    await this._recalcPrice(stock);
  }

  /** Recalcule le prix selon l'usage des 24h : plus utilisé = moins cher (inflation). */
  async _recalcPrice(stock) {
    // Formule : chaque usage baisse le prix de 2%
    // On ajoute une petite part de volatilité aléatoire (±1%) pour rendre le marché vivant
    // Prix calculé depuis BASE_PRICE (jamais depuis le prix courant) :
    // sinon la dépréciation devient exponentielle et tout tombe à PRICE_MIN.
    const volatility = (Math.random() * 0.02) - 0.01;
    const usageFactor = Math.max(0.5, 1 - (stock.usageCount * 0.02) + volatility);
    let newPrice = Math.round(BASE_PRICE * usageFactor);
    newPrice = Math.max(PRICE_MIN, Math.min(PRICE_MAX, newPrice));

    const history = [...(stock.history || []), stock.price].slice(-24);
    await EmojiStock.updateOne({ emojiId: stock.emojiId }, { price: newPrice, history });
  }

  /** Reset des usages 24h + retour progressif vers la base (évite l'effet boule de neige). */
  async dailyReset() {
    const stocks = await EmojiStock.find();
    for (const s of stocks) {
      let newPrice;
      if (s.price < BASE_PRICE) {
        // Remontée vers BASE_PRICE sans dépasser la base (empêche le farm après chute)
        newPrice = Math.min(BASE_PRICE, s.price + Math.max(1, Math.round((BASE_PRICE - s.price) * 0.2)));
      } else {
        // Légère prime de rareté si inutilisé, plafonnée à 2× BASE_PRICE
        const rarityBonus = s.usageCount === 0 ? (Math.random() * 0.03) : 0;
        newPrice = Math.min(BASE_PRICE * 2, Math.round(s.price * (1 + rarityBonus)));
      }
      newPrice = Math.max(PRICE_MIN, Math.min(PRICE_MAX, newPrice));
      const history  = [...(s.history || []), s.price].slice(-24);

      await EmojiStock.updateOne(
        { emojiId: s.emojiId },
        { usageCount: 0, price: newPrice, history }
      );
    }
    return stocks.length;
  }

  /** Achat de parts. Retourne { success, cost, newBalance }. */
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

    return { success: true, cost, newBalance: result.balance, price: stock.price };
  }

  /** Vente de parts. Retourne { success, gained }. */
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

    return { success: true, gained, price: stock.price, profit: gained - (pos.avgPrice * shares) };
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
