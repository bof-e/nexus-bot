const mongoose = require('mongoose');

const userReminderSchema = new mongoose.Schema({
  discordId: { type: String, required: true },
  guildId:   { type: String, required: true },
  channelId: { type: String, required: true },
  message:   { type: String, required: true },
  remindAt:  { type: Number, required: true },
  sent:      { type: Boolean, default: false },
});

userReminderSchema.index({ sent: 1, remindAt: 1 });

module.exports = mongoose.model('UserReminder', userReminderSchema);
