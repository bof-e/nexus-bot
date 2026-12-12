const WarnRepository = require('../database/WarnRepository');
const Warning        = require('../database/models/Warning');
const LogService     = require('./LogService');
const embedBuilder   = require('../utils/embedBuilder');
const logger         = require('../utils/logger');

/**
 * Modération partagée entre /warn, /mod timeout et les outils IA
 * suggestWarn / suggestTimeout.
 */
class ModerationService {
  /**
   * warn({ guild, target, moderator, reason })
   * target = User Discord, moderator = User Discord.
   * Renvoie { count, sanction } comme WarnRepository.add.
   */
  async warn({ guild, target, moderator, reason = 'Aucune raison spécifiée' }) {
    const { count, sanction } = await WarnRepository.add(
      target.id, guild.id, reason, moderator.id
    );

    logger.info(`[Warn] ${moderator.username} → ${target.username} (${count} warns) : ${reason}`);
    await LogService.logModeration(guild, moderator, target, 'WARN', reason).catch(() => {});

    if (sanction?.action === 'mute') {
      try {
        const member = await guild.members.fetch(target.id);
        await member.timeout(sanction.duration, `Auto-mute : ${count} avertissements`);
      } catch (e) {
        logger.warn(`[Warn] Impossible d'appliquer le mute Discord : ${e.message}`);
      }
    }

    return { count, sanction };
  }

  /**
   * timeout({ guild, target, moderator, minutes, reason })
   * minutes : 1 à 40 320 (28 jours, max Discord).
   */
  async timeout({ guild, target, moderator, minutes, reason = 'Aucune raison spécifiée' }) {
    minutes = Math.min(Math.max(Number(minutes) || 1, 1), 40320);
    const member = await guild.members.fetch(target.id);
    await member.timeout(minutes * 60 * 1000, `${moderator.username}: ${reason}`);
    await Warning.create({
      discordId: target.id,
      guildId: guild.id,
      reason: `Timeout (${minutes}m) : ${reason}`,
      moderator: moderator.id,
      type: 'timeout',
    }).catch(() => {});
    await LogService.logModeration(guild, moderator, target, `TIMEOUT (${minutes}m)`, reason);
    logger.info(`[Mod] TIMEOUT : ${target.username} (${minutes}min) par ${moderator.username}. Raison: ${reason}`);
    return { minutes };
  }

  /** Embed de résultat warn (partagé /warn add et outils). */
  warnEmbed({ target, reason, count, sanction }) {
    const sanctionText = sanction
      ? `\n⚠️ **Sanction automatique déclenchée : ${sanction.label}**`
      : '';
    return embedBuilder.base(0xFFA500)
      .setTitle('⚠️ Avertissement ajouté')
      .setDescription(
        `<@${target.id}> a reçu un avertissement.\n`
        + `📌 Raison : *${reason}*\n`
        + `🔢 Total : **${count} warn${count > 1 ? 's' : ''}**`
        + sanctionText
      )
      .addFields({
        name: 'Seuils automatiques',
        value: Object.entries(WarnRepository.getThresholds())
          .map(([n, s]) => `**${n} warns** → ${s.label}`)
          .join('\n'),
        inline: true,
      })
      .setTimestamp();
  }
}

module.exports = new ModerationService();
