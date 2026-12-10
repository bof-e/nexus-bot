const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags,
} = require('discord.js');
const WarnRepository = require('../../database/WarnRepository');
const ModerationService = require('../../services/ModerationService');
const embedBuilder   = require('../../utils/embedBuilder');
const logger         = require('../../utils/logger');
const LogService     = require('../../services/LogService');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Système d\'avertissements progressifs (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)

    .addSubcommand(sub =>
      sub.setName('add')
        .setDescription('Ajouter un avertissement à un membre')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre ciblé').setRequired(true))
        .addStringOption(opt => opt.setName('raison').setDescription('Raison').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('list')
        .setDescription('Voir les avertissements d\'un membre')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre ciblé').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('clear')
        .setDescription('Effacer tous les avertissements d\'un membre')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre ciblé').setRequired(true))
    ),

  async execute(interaction) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const sub    = interaction.options.getSubcommand();
    const target = interaction.options.getUser('membre');

    if (target?.bot) {
      return interaction.editReply({ embeds: [embedBuilder.error('Action impossible', 'Tu ne peux pas avertir un bot.')] });
    }
    const targetMember = target ? await interaction.guild.members.fetch(target.id).catch(() => null) : null;
    if (sub === 'add' && (!targetMember || !targetMember.manageable ||
      (interaction.member.id !== interaction.guild.ownerId && interaction.member.roles.highest.comparePositionTo(targetMember.roles.highest) <= 0))) {
      return interaction.editReply({ embeds: [embedBuilder.error('Permission refusée', 'Tu ne peux pas avertir ce membre.')] });
    }

    // ── /warn add ────────────────────────────────────────────────────────────
    if (sub === 'add') {
      const raison = interaction.options.getString('raison') || 'Aucune raison spécifiée';
      const { count, sanction } = await ModerationService.warn({
        guild: interaction.guild,
        target,
        moderator: interaction.user,
        reason: raison,
      });

      const embed = ModerationService.warnEmbed({ target, reason: raison, count, sanction });
      await LogService.logModeration(interaction.guild, interaction.user, target, 'WARN', raison).catch(() => {});

      return interaction.editReply({ embeds: [embed] });
    }

    // ── /warn list ───────────────────────────────────────────────────────────
    if (sub === 'list') {
      const warns = await WarnRepository.list(target.id, interaction.guild.id);
      const count = await WarnRepository.count(target.id, interaction.guild.id);

      if (!warns.length) {
        return interaction.editReply({
          embeds: [embedBuilder.success('Aucun avertissement', `<@${target.id}> n'a aucun warn. Clean.`)],
        });
      }

      const lines = warns.slice(0, 10).map((w, i) => {
        const date = new Date(w.createdAt).toLocaleDateString('fr-FR');
        return `**${i + 1}.** ${date} — *${w.reason}* (par <@${w.moderator}>)`;
      });

      const embed = embedBuilder.base(0xFFA500)
        .setTitle(`⚠️ Avertissements de ${target.username}`)
        .setDescription(`**${count} warn${count > 1 ? 's' : ''}** au total\n\n` + lines.join('\n'))
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    // ── /warn clear ──────────────────────────────────────────────────────────
    if (sub === 'clear') {
      const deleted = await WarnRepository.clear(target.id, interaction.guild.id);
      logger.info(`[Warn] ${interaction.user.username} a effacé ${deleted} warns de ${target.username}`);

      return interaction.editReply({
        embeds: [embedBuilder.success(
          'Warns effacés',
          `**${deleted}** avertissement${deleted > 1 ? 's' : ''} supprimé${deleted > 1 ? 's' : ''} pour <@${target.id}>.`
        )],
      });
    }
  },
};
