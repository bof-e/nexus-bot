const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');
const { isSafeAssignableRole } = require('../../utils/roleSafety');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('reactionrole')
    .setDescription('Créer un message d\'attribution de rôles (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addStringOption(opt => opt.setName('titre').setDescription('Titre de l\'embed').setRequired(true))
    .addStringOption(opt => opt.setName('description').setDescription('Description de l\'embed').setRequired(true))
    .addRoleOption(opt => opt.setName('role1').setDescription('Premier rôle').setRequired(true))
    .addStringOption(opt => opt.setName('label1').setDescription('Texte du bouton 1').setRequired(true))
    .addRoleOption(opt => opt.setName('role2').setDescription('Deuxième rôle').setRequired(false))
    .addStringOption(opt => opt.setName('label2').setDescription('Texte du bouton 2').setRequired(false))
    .addRoleOption(opt => opt.setName('role3').setDescription('Troisième rôle').setRequired(false))
    .addStringOption(opt => opt.setName('label3').setDescription('Texte du bouton 3').setRequired(false)),

  async execute(interaction) {
    const titre = interaction.options.getString('titre');
    const desc = interaction.options.getString('description');

    const roles = [];
    for (let i = 1; i <= 3; i++) {
      const role = interaction.options.getRole(`role${i}`);
      const label = interaction.options.getString(`label${i}`);
      if (role && label) {
        roles.push({ role, label });
      }
    }

    const unsafe = roles.find(({ role }) => !isSafeAssignableRole(role, interaction.guild, interaction.member).ok);
    if (unsafe) {
      const check = isSafeAssignableRole(unsafe.role, interaction.guild, interaction.member);
      return interaction.reply({ content: `❌ ${check.reason}`, flags: MessageFlags.Ephemeral });
    }

    const embed = embedBuilder.base(0x9B59B6)
      .setTitle(titre)
      .setDescription(desc);

    const row = new ActionRowBuilder();
    roles.forEach((r, idx) => {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`role_toggle_${r.role.id}`)
          .setLabel(r.label)
          .setStyle(ButtonStyle.Primary)
      );
    });

    await interaction.channel.send({ embeds: [embed], components: [row] });
    return interaction.reply({ content: '✅ Message de rôles créé !', flags: MessageFlags.Ephemeral });
  },

  async handleButton(interaction) {
    if (!interaction.customId.startsWith('role_toggle_')) return;

    const roleId = interaction.customId.split('_')[2];
    const member = interaction.member;
    const role = interaction.guild.roles.cache.get(roleId);

    if (!role) {
      return interaction.reply({ content: '❌ Rôle introuvable.', flags: MessageFlags.Ephemeral });
    }
    const safety = isSafeAssignableRole(role, interaction.guild);
    if (!safety.ok) {
      return interaction.reply({ content: `❌ ${safety.reason}`, flags: MessageFlags.Ephemeral });
    }

    try {
      if (member.roles.cache.has(roleId)) {
        await member.roles.remove(roleId);
        return interaction.reply({ content: `✅ Le rôle **${role.name}** t'a été retiré.`, flags: MessageFlags.Ephemeral });
      } else {
        await member.roles.add(roleId);
        return interaction.reply({ content: `✅ Le rôle **${role.name}** t'a été attribué !`, flags: MessageFlags.Ephemeral });
      }
    } catch (err) {
      logger.error(`[ReactionRole] Erreur : ${err.message}`);
      return interaction.reply({ content: '❌ Je n\'ai pas la permission de gérer ce rôle. Vérifie ma hiérarchie.', flags: MessageFlags.Ephemeral });
    }
  }
};
