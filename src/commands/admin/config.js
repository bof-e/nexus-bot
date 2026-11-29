const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const UserRepository = require('../../database/UserRepository');
const embedBuilder = require('../../utils/embedBuilder');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configurer les paramètres du bot (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub =>
      sub.setName('logs')
        .setDescription('Définir le salon de logs')
        .addChannelOption(opt => opt.setName('salon').setDescription('Salon textuel').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('tickets')
        .setDescription('Définir la catégorie des tickets')
        .addChannelOption(opt => opt.setName('categorie').setDescription('Catégorie de salons').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('automod')
        .setDescription('Activer ou désactiver l\'auto-modération')
        .addBooleanOption(opt => opt.setName('actif').setDescription('Etat').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('welcome')
        .setDescription('Définir le salon de bienvenue')
        .addChannelOption(opt => opt.setName('salon').setDescription('Salon textuel').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('verify')
        .setDescription('Définir le rôle de vérification')
        .addRoleOption(opt => opt.setName('role').setDescription('Rôle à donner').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('ia')
        .setDescription('Activer/désactiver les fonctions IA ambiantes')
        .addStringOption(opt =>
          opt.setName('fonction')
            .setDescription('Fonction IA')
            .setRequired(true)
            .addChoices(
              { name: 'Vision (images)',              value: 'vision' },
              { name: 'Modération liens',             value: 'mod_lien' },
              { name: 'Événements IA',                value: 'evenements_ia' },
              { name: 'Récap hebdomadaire',           value: 'recap_hebdo' },
              { name: 'Matchmaking LFG',              value: 'matchmaking_lfg' },
              { name: 'Annonce vocale proactive',     value: 'vocal_proactif' },
            )
        )
        .addBooleanOption(opt => opt.setName('actif').setDescription('Activer ?').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    if (sub === 'logs') {
      const channel = interaction.options.getChannel('salon');
      if (!channel.isTextBased()) {
        return interaction.editReply({ content: '❌ Le salon doit être textuel.' });
      }
      await UserRepository.setSetting('log_channel', channel.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Salon de logs défini sur <#${channel.id}>.`)] });
    }

    if (sub === 'tickets') {
      const category = interaction.options.getChannel('categorie');
      if (category.type !== 4) { // 4 = GuildCategory
        return interaction.editReply({ content: '❌ Tu dois sélectionner une catégorie.' });
      }
      await UserRepository.setSetting('ticket_category_id', category.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Catégorie des tickets définie sur **${category.name}**.`)] });
    }

    if (sub === 'automod') {
      const active = interaction.options.getBoolean('actif');
      await UserRepository.setSetting('automod_enabled', active ? '1' : '0');
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Auto-modération **${active ? 'activée' : 'désactivée'}**.`)] });
    }

    if (sub === 'welcome') {
      const channel = interaction.options.getChannel('salon');
      if (!channel.isTextBased()) return interaction.editReply({ content: '❌ Salon invalide.' });
      await UserRepository.setSetting('welcome_channel_id', channel.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Salon de bienvenue défini sur <#${channel.id}>.`)] });
    }

    if (sub === 'verify') {
      const role = interaction.options.getRole('role');
      await UserRepository.setSetting('verify_role_id', role.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Rôle de vérification défini sur **${role.name}**.`)] });
    }

    if (sub === 'ia') {
      const Features = require('../../services/ai/Features');
      const fonction = interaction.options.getString('fonction');
      const actif = interaction.options.getBoolean('actif');
      await Features.set(fonction, actif);
      const label = Features.FEATURES[fonction] || fonction;
      return interaction.editReply({
        embeds: [embedBuilder.success('Fonction IA', `**${label}** ${actif ? 'activée' : 'désactivée'}.`)],
      });
    }
  },
};
