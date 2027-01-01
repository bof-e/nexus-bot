const RSSFeed = require('./models/RSSFeed');

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class RSSFeedRepository {
  async findAll() {
    return RSSFeed.find().sort({ gameName: 1 }).lean();
  }

  async findEnabled() {
    return RSSFeed.find({ enabled: true }).sort({ gameName: 1 }).lean();
  }

  async findByGame(gameName) {
    if (!gameName) return null;
    return RSSFeed.findOne({ gameName: new RegExp(`^${escapeRegex(String(gameName).trim())}$`, 'i') });
  }

  async count() {
    return RSSFeed.countDocuments();
  }

  async upsertFeed({ gameName, url, channelId = null, addedBy = null, enabled = true }) {
    const cleanName = String(gameName).trim();
    const existing = await this.findByGame(cleanName);
    if (existing) {
      existing.url = url;
      existing.channelId = channelId;
      existing.enabled = enabled;
      existing.lastError = null;
      existing.failCount = 0;
      if (addedBy) existing.addedBy = addedBy;
      await existing.save();
      return { feed: existing, created: false };
    }
    const feed = await RSSFeed.create({
      gameName: cleanName,
      url,
      channelId,
      enabled,
      addedBy,
    });
    return { feed, created: true };
  }

  async deleteByGame(gameName) {
    const existing = await this.findByGame(gameName);
    if (!existing) return null;
    await RSSFeed.deleteOne({ _id: existing._id });
    return existing;
  }

  async setEnabled(gameName, enabled) {
    const existing = await this.findByGame(gameName);
    if (!existing) return null;
    existing.enabled = !!enabled;
    await existing.save();
    return existing;
  }

  async markSuccess(id, { lastUpdateTime, lastItemKey, lastTitle, lastCheckedAt = Date.now() }) {
    const update = { lastCheckedAt, lastError: null, failCount: 0 };
    if (lastUpdateTime !== undefined) update.lastUpdateTime = lastUpdateTime;
    if (lastItemKey !== undefined) update.lastItemKey = lastItemKey;
    if (lastTitle !== undefined) update.lastTitle = lastTitle;
    return RSSFeed.updateOne({ _id: id }, { $set: update });
  }

  async markFailure(id, errorMsg, lastCheckedAt = Date.now()) {
    return RSSFeed.updateOne(
      { _id: id },
      { $set: { lastError: String(errorMsg || 'Erreur inconnue').slice(0, 300), lastCheckedAt }, $inc: { failCount: 1 } }
    );
  }
}

module.exports = new RSSFeedRepository();
