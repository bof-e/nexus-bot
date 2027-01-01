const Suggestion = require('./models/Suggestion');

class SuggestionRepository {
  async create(discordId, content) {
    return Suggestion.create({ discordId, content });
  }
  async setMessage(id, messageId, channelId) {
    return Suggestion.findByIdAndUpdate(id, { messageId, channelId }, { new: true });
  }
  async vote(id, discordId, type) {
    const update = type === 'up'
      ? { $pull: { downvotes: discordId }, $addToSet: { upvotes: discordId } }
      : { $pull: { upvotes: discordId }, $addToSet: { downvotes: discordId } };
    return Suggestion.findOneAndUpdate(
      { _id: id, status: 'pending', discordId: { $ne: discordId } },
      update,
      { new: true }
    );
  }
  async setStatus(id, status, adminNote = '') {
    return Suggestion.findByIdAndUpdate(id, { status, adminNote }, { new: true });
  }
  async getRecent(limit = 10) {
    return Suggestion.find().sort({ createdAt: -1 }).limit(limit);
  }
  async getById(id) { return Suggestion.findById(id); }
  async getByMessageId(messageId) { return Suggestion.findOne({ messageId }); }
  async getPending(limit = 5) {
    return Suggestion.find({ status: 'pending' }).sort({ createdAt: -1 }).limit(limit);
  }
}
module.exports = new SuggestionRepository();
