const { SlashCommandBuilder } = require('discord.js');
const PollService      = require('../../services/PollService');
const embedBuilder     = require('../../utils/embedBuilder');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sond')
    .setDescription('Lance un sondage dans ce salon')
    .addStringOption(opt =>
      opt.setName('question')
        .setDescription('La question du sondage')
        .setRequired(true)
        .setMaxLength(256)
    )
    .addStringOption(opt => opt.setName('option1').setDescription('Option 1').setRequired(true).setMaxLength(100))
    .addStringOption(opt => opt.setName('option2').setDescription('Option 2').setRequired(true).setMaxLength(100))
    .addStringOption(opt => opt.setName('option3').setDescription('Option 3').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option4').setDescription('Option 4').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option5').setDescription('Option 5').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option6').setDescription('Option 6').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option7').setDescription('Option 7').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option8').setDescription('Option 8').setRequired(false).setMaxLength(100))
    .addIntegerOption(opt =>
      opt.setName('duree')
        .setDescription('Durée en heures (défaut 24h, max 168h)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(168)
    )
    .addBooleanOption(opt =>
      opt.setName('multiple')
        .setDescription('Autoriser plusieurs choix ? (défaut : non — choix unique)')
        .setRequired(false)
    ),

  async execute(interaction) {
    try { await interaction.deferReply({ flags: require('discord.js').MessageFlags.Ephemeral }); } catch { return; }
    const question  = interaction.options.getString('question');
    const dureeH    = Math.min(interaction.options.getInteger('duree') ?? 24, 168);
    const multiple  = interaction.options.getBoolean('multiple') ?? false;

    const options = [];
    for (let i = 1; i <= 8; i++) {
      const opt = interaction.options.getString(`option${i}`);
      if (opt) options.push(opt);
    }

    const result = await PollService.create({
      channel: interaction.channel,
      creator: { id: interaction.user.id, username: interaction.user.username },
      question,
      options,
      durationH: dureeH,
      multiple,
    });
    if (result.error) {
      return interaction.editReply({ embeds: [embedBuilder.error('Sondage', 'Options invalides (2 à 8 requises).')] });
    }
    return interaction.editReply({ content: '✅ Sondage créé !' });
  },
};
