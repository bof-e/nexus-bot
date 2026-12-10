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
      sub.setName('salon')
        .setDescription('Configurer un salon utilisé par Nexus')
        .addStringOption(opt => opt.setName('usage').setDescription('Usage du salon').setRequired(true).addChoices(
          { name: 'Hall of fame', value: 'hall_of_fame_channel_id' },
          { name: 'Clans', value: 'clans_channel_id' },
          { name: 'Staff', value: 'staff_channel_id' },
          { name: 'Suggestions', value: 'suggestions_channel' },
        ))
        .addChannelOption(opt => opt.setName('salon').setDescription('Salon textuel').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('staff-role')
        .setDescription('Définir le rôle de l’équipe de tickets')
        .addRoleOption(opt => opt.setName('role').setDescription('Rôle staff').setRequired(true))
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
              { name: 'Rapport mensuel staff',         value: 'rapport_mensuel' },
              { name: 'Matchmaking LFG',              value: 'matchmaking_lfg' },
              { name: 'Annonce vocale proactive',     value: 'vocal_proactif' },
              { name: 'Accueil IA nouveaux membres',  value: 'accueil_ia' },
              { name: 'Rattrapage (/rattrapage)',     value: 'rattrapage' },
              { name: 'Planificateur de sessions',    value: 'planificateur' },
              { name: 'Rivalités automatiques',       value: 'rivalites' },
              { name: 'Tickets assistés IA',          value: 'tickets_ia' },
              { name: 'Carte de joueur (/carte)',     value: 'carte_joueur' },
              { name: 'Hall of fame',                 value: 'hall_of_fame' },
              { name: 'Tournois',                     value: 'tournois' },
              { name: 'Campagne de clans',            value: 'campagne_clans' },
              { name: 'Gouverneur d\'initiatives',    value: 'initiatives' },
            )
        )
        .addBooleanOption(opt => opt.setName('actif').setDescription('Activer ?').setRequired(true))
        .addStringOption(opt =>
          opt.setName('mode')
            .setDescription('Mode initiatives (off/shadow/live) — avec fonction=initiatives')
            .addChoices(
              { name: 'Off',    value: 'off' },
              { name: 'Ombre',  value: 'shadow' },
              { name: 'Live',   value: 'live' },
            )
        )
        .addChannelOption(opt =>
          opt.setName('salon')
            .setDescription('Salon pour les initiatives (avec canaux=…)')
            .addChannelTypes(0) // GuildText
        )
        .addStringOption(opt =>
          opt.setName('canaux')
            .setDescription('Gestion des salons autorisés (fonction=initiatives)')
            .addChoices(
              { name: 'Remplacer par salon', value: 'remplacer' },
              { name: 'Ajouter salon',       value: 'ajouter' },
              { name: 'Retirer salon',       value: 'retirer' },
              { name: 'Remettre le défaut',  value: 'defaut' },
            )
        )
        .addStringOption(opt =>
          opt.setName('detecteurs')
            .setDescription('Détecteurs actifs, CSV (vide = tous)')
        )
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

    if (sub === 'salon') {
      const channel = interaction.options.getChannel('salon');
      if (!channel?.isTextBased()) return interaction.editReply({ content: '❌ Le salon doit être textuel.' });
      const usage = interaction.options.getString('usage');
      await UserRepository.setSetting(usage, channel.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Salon configuré sur <#${channel.id}>.`)] });
    }

    if (sub === 'staff-role') {
      const role = interaction.options.getRole('role');
      if (role.managed || role.permissions.has(PermissionFlagsBits.Administrator)) {
        return interaction.editReply({ content: '❌ Choisis un rôle staff non administrateur.' });
      }
      await UserRepository.setSetting('staff_role_id', role.id);
      return interaction.editReply({ embeds: [embedBuilder.success('Configuration', `Rôle staff défini sur **${role.name}**.`)] });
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

      const notes = [];
      if (fonction === 'initiatives') {
        const mode = interaction.options.getString('mode');
        if (mode) {
          await UserRepository.setSetting('initiative_mode', mode);
          notes.push(`mode **${mode}** (off / shadow / live)`);
        }
        // Salons autorisés : whitelist initiative_channels
        const salon = interaction.options.getChannel('salon');
        const canaux = interaction.options.getString('canaux') || 'remplacer';
        if (salon) {
          const cur = (await UserRepository.getSetting('initiative_channels') || '')
            .split(',').map(s => s.trim()).filter(Boolean);
          let next;
          if (canaux === 'ajouter') next = [...new Set([...cur, salon.id])];
          else if (canaux === 'retirer') next = cur.filter(id => id !== salon.id);
          else next = [salon.id];
          await UserRepository.setSetting('initiative_channels', next.join(','));
          notes.push(`salons autorisés : ${next.length ? next.map(id => `<#${id}>`).join(', ') : '_aucun (config par défaut)_'}`);
        } else if (canaux === 'defaut') {
          await UserRepository.setSetting('initiative_channels', '');
          notes.push('salons autorisés : _défaut (salon gaming)_');
        }
        // Sélection des détecteurs (CSV ; vide = tous)
        const detecteurs = interaction.options.getString('detecteurs');
        if (detecteurs !== null) {
          const ids = detecteurs.split(',').map(s => s.trim()).filter(Boolean);
          await UserRepository.setSetting('initiative_detectors', ids.join(','));
          notes.push(`détecteurs : ${ids.length ? ids.join(', ') : '_tous_'}`);
        }
      }

      const label = Features.FEATURES[fonction] || fonction;
      return interaction.editReply({
        embeds: [embedBuilder.success('Fonction IA',
          `**${label}** ${actif ? 'activée' : 'désactivée'}.` + (notes.length ? `\n${notes.join('\n')}` : ''))],
      });
    }
  },
};
