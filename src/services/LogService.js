const embedBuilder = require('../utils/embedBuilder');
const UserRepository = require('../database/UserRepository');
const config = require('../../config');
const logger = require('../utils/logger');

class LogService {
  async log(guild, type, title, description, color = null) {
    const channelId = await UserRepository.getSetting('log_channel');
    if (!channelId) return;

    try {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel?.isTextBased()) return;

      const embed = embedBuilder.base(color || 0x3498DB)
        .setTitle(`[${type}] ${title}`)
        .setDescription(description)
        .setTimestamp();

      await channel.send({ embeds: [embed] });
    } catch (err) {
      logger.error(`[LogService] Erreur d'envoi de log : ${err.message}`);
    }
  }

  async logModeration(guild, moderator, target, action, reason) {
    const description = [
      `**Action** : ${action}`,
      `**Cible** : <@${target.id}> (${target.id})`,
      `**Modérateur** : <@${moderator.id}>`,
      `**Raison** : ${reason}`
    ].join('\n');

    await this.log(guild, 'MODÉRATION', action, description, 0xE74C3C);
  }

  async logAutoMod(guild, user, type, content) {
    const description = [
      `**Utilisateur** : <@${user.id}> (${user.id})`,
      `**Type** : ${type}`,
      `**Contenu détecté** : ||${content.slice(0, 500)}||`
    ].join('\n');

    await this.log(guild, 'AUTO-MOD', 'Message supprimé', description, 0xF1C40F);
  }
}

module.exports = new LogService();
