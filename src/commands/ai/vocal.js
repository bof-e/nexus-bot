const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const VoiceTrackerService = require('../../services/VoiceTrackerService');
const VoiceSession = require('../../database/models/VoiceSession');
const VoicePair   = require('../../database/models/VoicePair');
const User        = require('../../database/models/User');
const embedBuilder = require('../../utils/embedBuilder');
const logger      = require('../../utils/logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vocal')
    .setDescription('Suivi vocal en métadonnées — qui est en vocal, avec qui, depuis quand')
    .addSubcommand(sub =>
      sub.setName('qui')
        .setDescription('Résumé du vocal en direct')
    )
    .addSubcommand(sub =>
      sub.setName('moi')
        .setDescription('Ton temps vocal et tes duos')
    )
    .addSubcommand(sub =>
      sub.setName('duos')
        .setDescription('Les membres avec qui quelqu\'un a passé le plus de temps')
        .addUserOption(opt => opt.setName('membre').setDescription('Membre (défaut : toi)').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('confidentialite')
        .setDescription('Activer ou désactiver ton suivi vocal')
        .addStringOption(opt =>
          opt.setName('etat')
            .setDescription('Activer ou désactiver le suivi')
            .setRequired(true)
            .addChoices(
              { name: 'Désactiver le suivi', value: 'desactiver' },
              { name: 'Activer le suivi',    value: 'activer'   },
            )
        )
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    try {
      if (sub === 'qui') {
        const text = await VoiceTrackerService.nowSummary(interaction.guild, interaction.member);
        return interaction.editReply({ content: text });
      }

      if (sub === 'moi') {
        const moi = await VoiceTrackerService.getVoiceInfo('user', {}, {
          guild: interaction.guild, member: interaction.member, discordId: interaction.user.id,
        });
        const duos = await VoiceTrackerService.getVoiceInfo('duos', { limit: 5 }, {
          guild: interaction.guild, member: interaction.member, discordId: interaction.user.id,
        });
        return interaction.editReply({ content: `${moi}\n\n${duos}` });
      }

      if (sub === 'duos') {
        const target = interaction.options.getUser('membre') || interaction.user;
        const text = await VoiceTrackerService.getVoiceInfo('duos', { limit: 10 }, {
          guild: interaction.guild, member: interaction.member, discordId: target.id,
        });
        return interaction.editReply({ content: text });
      }

      if (sub === 'confidentialite') {
        const etat = interaction.options.getString('etat');
        const optOut = etat === 'desactiver';

        await User.updateOne(
          { discordId: interaction.user.id },
          { $set: { voiceTrackingOptOut: optOut } },
          { upsert: true }
        );
        await VoiceTrackerService.setOptOut(interaction.user.id, optOut);

        if (optOut) {
          // Efface l'historique vocal du membre
          await VoiceSession.deleteMany({ discordId: interaction.user.id });
          await VoicePair.deleteMany({ $or: [{ userA: interaction.user.id }, { userB: interaction.user.id }] });
        }

        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Confidentialité vocale',
            optOut
              ? 'Tu es **hors suivi** : Nexus ne voit plus tes présences vocales et ton historique a été effacé.'
              : 'Tu es **de nouveau suivi** : Nexus pourra voir tes métadonnées vocales (salon, durée, avec qui — jamais l\'audio).'
          )],
        });
      }
    } catch (e) {
      logger.error(`[/vocal] Erreur : ${e.message}`);
      return interaction.editReply({
        embeds: [embedBuilder.error('Erreur', 'Une erreur est survenue. Réessaie.')],
      });
    }
  },
};
