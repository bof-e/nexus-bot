const { SlashCommandBuilder } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Affiche la latence du bot'),

  async execute(interaction) {
    const sent = await interaction.reply({ content: 'Calcul du ping...', fetchReply: true });
    const latency = sent.createdTimestamp - interaction.createdTimestamp;
    const apiLatency = interaction.client.ws.ping;

    const embed = embedBuilder.base(embedBuilder.COLORS.info)
      .setTitle('🏓 Pong !')
      .addFields(
        { name: 'Latence Bot', value: `\`${latency}ms\``, inline: true },
        { name: 'Latence API', value: `\`${apiLatency}ms\``, inline: true }
      )
      .setFooter({ text: 'Nexus Status' });

    await interaction.editReply({ content: null, embeds: [embed] });
  },
};
