const Poll = require('./models/Poll');

class PollRepository {
  async save(messageId, channelId, question, options, endTime, multiple = false) {
    await Poll.findOneAndUpdate(
      { messageId },
      { channelId, question, options, endTime, multiple },
      { upsert: true }
    );
  }

  async find(messageId) {
    return Poll.findOne({ messageId });
  }

  async delete(messageId) {
    await Poll.deleteOne({ messageId });
  }

  async getActive() {
    return Poll.find({ endTime: { $gt: Date.now() } });
  }

  async getExpired() {
    return Poll.find({ endTime: { $lte: Date.now() } });
  }
}

module.exports = new PollRepository();
