const Ticket = require('./models/Ticket');

class TicketRepository {
  async create(guildId, userId, channelId, category = 'Général') {
    return Ticket.create({ guildId, userId, channelId, category });
  }

  async findByChannel(channelId) {
    return Ticket.findOne({ channelId });
  }

  async claim(channelId, moderatorId) {
    return Ticket.findOneAndUpdate(
      { channelId, status: 'open' },
      { status: 'claimed', claimedBy: moderatorId },
      { new: true }
    );
  }

  async close(channelId) {
    return Ticket.findOneAndUpdate(
      { channelId, status: { $ne: 'closed' } },
      { status: 'closed', closedAt: Date.now() },
      { new: true }
    );
  }

  async getUserActiveTicket(userId, guildId) {
    return Ticket.findOne({ userId, guildId, status: { $ne: 'closed' } });
  }
}

module.exports = new TicketRepository();
