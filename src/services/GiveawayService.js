const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const Giveaway = require('../database/models/Giveaway');
const embedBuilder = require('../utils/embedBuilder');

/**
 * Giveaway partagé entre /giveaway start et l'outil IA startGiveaway.
 */
class GiveawayService {
  /**
   * start({ channel, prize, durationMins, winnerCount })
   * Envoie l'annonce et crée le document Giveaway.
   */
  async start({ channel, prize, durationMins, winnerCount = 1 }) {
    durationMins = Math.min(Math.max(Number(durationMins) || 60, 1), 40320);
    winnerCount = Math.min(Math.max(Number(winnerCount) || 1, 1), 20);
    const endsAt = Date.now() + durationMins * 60000;

    const embed = embedBuilder.base(0xF1C40F)
      .setTitle(`🎉 GIVEAWAY : ${prize}`)
      .setDescription(`Clique sur le bouton pour participer !\n\n⌛ Finit : <t:${Math.floor(endsAt/1000)}:R>\n👤 Gagnants : **${winnerCount}**`)
      .setFooter({ text: 'Bonne chance !' });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('giveaway_join')
        .setLabel('Participer')
        .setEmoji('🎁')
        .setStyle(ButtonStyle.Primary)
    );

    const msg = await channel.send({ embeds: [embed], components: [row] });
    await Giveaway.create({
      messageId: msg.id,
      channelId: channel.id,
      guildId: channel.guildId,
      prize,
      winnerCount,
      endsAt,
    });
    return { message: msg };
  }
}

module.exports = new GiveawayService();
