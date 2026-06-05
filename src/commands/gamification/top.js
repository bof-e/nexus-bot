const { SlashCommandBuilder } = require('discord.js');
const UserRepository = require('../../database/UserRepository');
const embedBuilder = require('../../utils/embedBuilder');
const { levelFromXP } = require('../../utils/levelCalc');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('top')
    .setDescription('Affiche le classement XP du serveur')
    .addIntegerOption(opt =>
      opt.setName('limite')
        .setDescription('Nombre de membres (défaut 10, max 15)')
        .setRequired(false)
        .setMinValue(3)
        .setMaxValue(15)
    ),

  async execute(interaction) {
    try { await interaction.deferReply(); } catch { return; }

    const limit = Math.min(interaction.options.getInteger('limite') ?? 10, 15);
    const entries = await UserRepository.topByXP(limit);

    const embed = embedBuilder.leaderboard(entries, interaction.guild.name);

    // Ajouter le rang de l'utilisateur s'il n'est pas dans le top affiché
    const isInTop = entries.some(e => e.discordId === interaction.user.id);
    if (!isInTop) {
      const [rank, dbUser] = await Promise.all([
        UserRepository.getUserRank(interaction.user.id),
        UserRepository.findById(interaction.user.id)
      ]);

      if (rank && dbUser) {
        const level = levelFromXP(dbUser.xp);
        embed.setDescription(embed.data.description + `\n\n**...**\n**#${rank}** <@${interaction.user.id}> — Nv.**${level}** · ${dbUser.xp.toLocaleString()} XP`);
      }
    }

    await interaction.editReply({ embeds: [embed] });
  },
};
