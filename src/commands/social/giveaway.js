const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const Giveaway = require('../../database/models/Giveaway');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Gérer les giveaways')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
    .addSubcommand(sub =>
      sub.setName('start')
        .setDescription('Lancer un giveaway')
        .addStringOption(opt => opt.setName('prix').setDescription('Ce qu\'il y a à gagner').setRequired(true))
        .addIntegerOption(opt => opt.setName('duree').setDescription('Durée en minutes').setRequired(true))
        .addIntegerOption(opt => opt.setName('gagnants').setDescription('Nombre de gagnants (défaut 1)').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('reroll')
        .setDescription('Tirer un nouveau gagnant pour un giveaway terminé')
        .addStringOption(opt => opt.setName('id').setDescription('ID du message du giveaway').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'start') {
      const prize = interaction.options.getString('prix');
      const durationMins = interaction.options.getInteger('duree');
      const winnerCount = interaction.options.getInteger('gagnants') ?? 1;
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

      const msg = await interaction.channel.send({ embeds: [embed], components: [row] });
      await Giveaway.create({
        messageId: msg.id,
        channelId: interaction.channelId,
        guildId: interaction.guildId,
        prize,
        winnerCount,
        endsAt
      });

      return interaction.reply({ content: '✅ Giveaway lancé !', flags: MessageFlags.Ephemeral });
    }

    if (sub === 'reroll') {
      const msgId = interaction.options.getString('id');
      const g = await Giveaway.findOne({ messageId: msgId, ended: true });
      if (!g) return interaction.reply({ content: '❌ Giveaway introuvable ou non terminé.', flags: MessageFlags.Ephemeral });

      if (g.participants.length === 0) return interaction.reply({ content: '❌ Aucun participant.', flags: MessageFlags.Ephemeral });

      const winner = g.participants[Math.floor(Math.random() * g.participants.length)];
      return interaction.reply({ content: `🎉 **Reroll** : Le nouveau gagnant pour **${g.prize}** est <@${winner}> !` });
    }
  },

  async handleButton(interaction) {
    if (interaction.customId !== 'giveaway_join') return;

    const g = await Giveaway.findOne({ messageId: interaction.message.id });
    if (!g || g.ended) return interaction.reply({ content: '❌ Ce giveaway est terminé.', flags: MessageFlags.Ephemeral });

    if (g.participants.includes(interaction.user.id)) {
      return interaction.reply({ content: '❌ Tu participes déjà !', flags: MessageFlags.Ephemeral });
    }

    g.participants.push(interaction.user.id);
    await g.save();

    return interaction.reply({ content: '✅ Ta participation a été enregistrée !', flags: MessageFlags.Ephemeral });
  }
};
