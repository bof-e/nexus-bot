const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const Giveaway = require('../../database/models/Giveaway');
const GiveawayService = require('../../services/GiveawayService');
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
      await GiveawayService.start({
        channel: interaction.channel,
        prize,
        durationMins,
        winnerCount,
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

    const g = await Giveaway.findOneAndUpdate(
      { messageId: interaction.message.id, ended: false, participants: { $ne: interaction.user.id } },
      { $addToSet: { participants: interaction.user.id } },
      { new: true }
    );
    if (!g) {
      const existing = await Giveaway.findOne({ messageId: interaction.message.id }).select('ended').lean();
      return interaction.reply({
        content: existing?.ended ? '❌ Ce giveaway est terminé.' : '❌ Tu participes déjà !',
        flags: MessageFlags.Ephemeral,
      });
    }

    if (g.participants.includes(interaction.user.id)) {
      return interaction.reply({ content: '❌ Tu participes déjà !', flags: MessageFlags.Ephemeral });
    }


    return interaction.reply({ content: '✅ Ta participation a été enregistrée !', flags: MessageFlags.Ephemeral });
  }
};
