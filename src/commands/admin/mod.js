const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');
const LogService = require('../../services/LogService');
const ModerationService = require('../../services/ModerationService');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mod')
    .setDescription('Commandes de modération avancées (Admin)')
    .setDMPermission(false)

    // /mod ban
    .addSubcommand(sub =>
      sub.setName('ban')
        .setDescription('Bannir un membre du serveur')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre à bannir').setRequired(true))
        .addStringOption(opt => opt.setName('raison').setDescription('Raison du ban').setRequired(false))
        .addIntegerOption(opt => opt.setName('jours').setDescription('Supprimer les messages des X derniers jours (0-7)').setMinValue(0).setMaxValue(7).setRequired(false))
    )

    // /mod kick
    .addSubcommand(sub =>
      sub.setName('kick')
        .setDescription('Expulser un membre du serveur')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre à expulser').setRequired(true))
        .addStringOption(opt => opt.setName('raison').setDescription('Raison de l\'expulsion').setRequired(false))
    )

    // /mod timeout
    .addSubcommand(sub =>
      sub.setName('timeout')
        .setDescription('Mettre un membre en sourdine (timeout)')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre ciblé').setRequired(true))
        .addIntegerOption(opt => opt.setName('duree').setDescription('Durée en minutes').setMinValue(1).setMaxValue(40320).setRequired(true))
        .addStringOption(opt => opt.setName('raison').setDescription('Raison').setRequired(false))
    )

    // /mod clear
    .addSubcommand(sub =>
      sub.setName('clear')
        .setDescription('Supprimer un grand nombre de messages')
        .addIntegerOption(opt => opt.setName('nombre').setDescription('Nombre de messages à supprimer (1-100)').setMinValue(1).setMaxValue(100).setRequired(true))
    )

    // /mod history
    .addSubcommand(sub =>
      sub.setName('history')
        .setDescription('Voir l\'historique des sanctions d\'un membre')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre ciblé').setRequired(true))
    )

    // /mod unban
    .addSubcommand(sub =>
      sub.setName('unban')
        .setDescription('Débannir un membre via son ID')
        .addStringOption(opt => opt.setName('id').setDescription('ID de l\'utilisateur').setRequired(true))
        .addStringOption(opt => opt.setName('raison').setDescription('Raison').setRequired(false))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const requiredPermission = {
      ban: PermissionFlagsBits.BanMembers,
      kick: PermissionFlagsBits.KickMembers,
      timeout: PermissionFlagsBits.ModerateMembers,
      clear: PermissionFlagsBits.ManageMessages,
      history: PermissionFlagsBits.ModerateMembers,
      unban: PermissionFlagsBits.BanMembers,
    }[sub];
    if (!interaction.member.permissions.has(requiredPermission)) {
      return interaction.reply({ content: 'Permission insuffisante pour cette action.', flags: MessageFlags.Ephemeral });
    }

    if (sub === 'clear') {
      const amount = interaction.options.getInteger('nombre');
      try {
        const deleted = await interaction.channel.bulkDelete(amount, true);
        return interaction.reply({
          content: `✅ **${deleted.size}** messages ont été supprimés.`,
          flags: MessageFlags.Ephemeral
        });
      } catch (err) {
        return interaction.reply({
          content: `❌ Erreur : ${err.message}`,
          flags: MessageFlags.Ephemeral
        });
      }
    }

    // Pour ban, kick, timeout, history, unban, on a besoin d'un deferReply
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    const raison = interaction.options.getString('raison') || 'Aucune raison spécifiée';

    if (sub === 'unban') {
      try {
        const id = interaction.options.getString('id').trim();
        await interaction.guild.members.unban(id, `${interaction.user.username}: ${raison}`);
        await LogService.logModeration(interaction.guild, interaction.user, { id, username: id }, 'UNBAN', raison);
        return interaction.editReply({ embeds: [embedBuilder.success('Débanni', `L'utilisateur avec l'ID \`${id}\` a été débanni.`)] });
      } catch (err) {
        logger.error(`[Mod] Erreur execution unban: ${err.message}`);
        return interaction.editReply({ embeds: [embedBuilder.error('Erreur', `L'action a échoué : ${err.message}`)] });
      }
    }

    const targetUser = interaction.options.getUser('membre');
    const member = targetUser ? await interaction.guild.members.fetch(targetUser.id).catch(() => null) : null;

    if (!member) {
      return interaction.editReply({ embeds: [embedBuilder.error('Erreur', 'Membre introuvable sur ce serveur.')] });
    }

    if (!member.manageable) {
      return interaction.editReply({ embeds: [embedBuilder.error('Permission refusée', 'Je ne peux pas modérer ce membre (grade trop élevé ou manque de permissions).')] });
    }
    if (interaction.member.id !== interaction.guild.ownerId &&
        interaction.member.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
      return interaction.editReply({ embeds: [embedBuilder.error('Permission refusée', 'Tu ne peux pas modérer un membre de grade égal ou supérieur au tien.')] });
    }

    try {
      if (sub === 'ban') {
        const days = interaction.options.getInteger('jours') ?? 0;
        await member.ban({ deleteMessageSeconds: days * 24 * 3600, reason: `${interaction.user.username}: ${raison}` });
        await LogService.logModeration(interaction.guild, interaction.user, targetUser, 'BAN', raison);
        logger.info(`[Mod] BAN : ${targetUser.username} par ${interaction.user.username}. Raison: ${raison}`);
        return interaction.editReply({
          embeds: [embedBuilder.success('Membre banni', `<@${targetUser.id}> a été banni.\n📌 Raison : ${raison}`)]
        });
      }

      if (sub === 'kick') {
        await member.kick(`${interaction.user.username}: ${raison}`);
        await LogService.logModeration(interaction.guild, interaction.user, targetUser, 'KICK', raison);
        logger.info(`[Mod] KICK : ${targetUser.username} par ${interaction.user.username}. Raison: ${raison}`);
        return interaction.editReply({
          embeds: [embedBuilder.success('Membre expulsé', `<@${targetUser.id}> a été expulsé.\n📌 Raison : ${raison}`)]
        });
      }

      if (sub === 'timeout') {
        const dureeMins = interaction.options.getInteger('duree');
        await ModerationService.timeout({
          guild: interaction.guild,
          target: targetUser,
          moderator: interaction.user,
          minutes: dureeMins,
          reason: raison,
        });
        return interaction.editReply({
          embeds: [embedBuilder.success('Membre en sourdine', `<@${targetUser.id}> a été mis en sourdine pendant **${dureeMins}** minutes.\n📌 Raison : ${raison}`)]
        });
      }

      if (sub === 'history') {
        const WarnRepository = require('../../database/WarnRepository');
        const warns = await WarnRepository.list(targetUser.id, interaction.guild.id);

        const embed = embedBuilder.base(0x34495E)
          .setTitle(`📜 Historique : ${targetUser.username}`)
          .setThumbnail(targetUser.displayAvatarURL());

        if (warns.length === 0) {
          embed.setDescription('Aucune sanction enregistrée.');
        } else {
          const lines = warns.map((w, i) => `**${i+1}.** [${new Date(w.createdAt).toLocaleDateString()}] **${w.reason}** (par <@${w.moderator}>)`);
          embed.setDescription(lines.join('\n'));
        }

        return interaction.editReply({ embeds: [embed] });
      }
    } catch (err) {
      logger.error(`[Mod] Erreur execution ${sub}: ${err.message}`);
      return interaction.editReply({ embeds: [embedBuilder.error('Erreur', `L'action a échoué : ${err.message}`)] });
    }
  },
};
