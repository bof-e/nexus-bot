const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');
const UserRepository = require('../../database/UserRepository');
const { isSafeAssignableRole } = require('../../utils/roleSafety');

const verifyRoleKey = (guildId) => `verify_role_id:${guildId}`;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Configurer le système de vérification (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub =>
      sub.setName('setup')
        .setDescription('Envoie le message de vérification')
        .addChannelOption(opt => opt.setName('salon').setDescription('Salon textuel').setRequired(true))
        .addRoleOption(opt => opt.setName('role').setDescription('Rôle à donner après vérification').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
      const channel = interaction.options.getChannel('salon');
      const role = interaction.options.getRole('role');

      const safety = isSafeAssignableRole(role, interaction.guild, interaction.member);
      if (!safety.ok) {
        return interaction.reply({ content: `❌ ${safety.reason}`, flags: MessageFlags.Ephemeral });
      }

      await UserRepository.setSetting(verifyRoleKey(interaction.guildId), role.id);

      const embed = embedBuilder.base(0x2ECC71)
        .setTitle('✅ Vérification des membres')
        .setDescription(`Bienvenue sur **${interaction.guild.name}** !\n\nPour accéder au reste du serveur, merci de cliquer sur le bouton ci-dessous pour confirmer que tu n'es pas un bot et que tu acceptes les règles.`)
        .setFooter({ text: 'Nexus Security' });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('verify_member')
          .setLabel('Se vérifier')
          .setStyle(ButtonStyle.Success)
          .setEmoji('✅')
      );

      await channel.send({ embeds: [embed], components: [row] });
      return interaction.reply({ content: '✅ Système de vérification configuré !', flags: MessageFlags.Ephemeral });
    }
  },

  async handleButton(interaction) {
    if (interaction.customId !== 'verify_member') return;

    const roleId = await UserRepository.getSetting(verifyRoleKey(interaction.guildId));
    if (!roleId) return interaction.reply({ content: '❌ Erreur : Système non configuré.', flags: MessageFlags.Ephemeral });

    const role = interaction.guild.roles.cache.get(roleId);
    if (!role) return interaction.reply({ content: '❌ Erreur : Rôle introuvable.', flags: MessageFlags.Ephemeral });

    const safety = isSafeAssignableRole(role, interaction.guild);
    if (!safety.ok) {
      return interaction.reply({ content: `❌ ${safety.reason}`, flags: MessageFlags.Ephemeral });
    }

    try {
      if (interaction.member.roles.cache.has(roleId)) {
        return interaction.reply({ content: '✅ Tu es déjà vérifié !', flags: MessageFlags.Ephemeral });
      }

      await interaction.member.roles.add(role);
      return interaction.reply({ content: '✅ Vérification réussie ! Bienvenue sur le serveur.', flags: MessageFlags.Ephemeral });
    } catch (err) {
      return interaction.reply({ content: '❌ Erreur lors de l\'attribution du rôle. Vérifie mes permissions.', flags: MessageFlags.Ephemeral });
    }
  }
};
