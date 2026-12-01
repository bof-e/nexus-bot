const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const LFGRepository = require('../../database/LFGRepository');
const LFGService    = require('../../services/LFGService');
const embedBuilder  = require('../../utils/embedBuilder');
const { lfgEmbed, lfgRow } = require('../../utils/lfgView');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('lfg')
    .setDescription('Looking For Group — trouve des coéquipiers')
    .addSubcommand(s => s.setName('creer')
      .setDescription('Crée une annonce LFG')
      .addStringOption(o => o.setName('jeu').setDescription('Nom du jeu').setRequired(true).setMaxLength(50))
      .addStringOption(o => o.setName('description').setDescription('Détails (mode, rank, etc.)').setRequired(false).setMaxLength(200))
      .addIntegerOption(o => o.setName('joueurs').setDescription('Nombre de places (défaut 4)').setMinValue(2).setMaxValue(20).setRequired(false))
      .addIntegerOption(o => o.setName('duree').setDescription('Durée en heures (défaut 3h, max 24h)').setMinValue(1).setMaxValue(24).setRequired(false))
    )
    .addSubcommand(s => s.setName('liste')
      .setDescription('Voir les annonces LFG actives')
      .addStringOption(o => o.setName('jeu').setDescription('Filtrer par jeu').setRequired(false))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'creer') {
      try { await interaction.deferReply(); } catch { return; }

      const game    = interaction.options.getString('jeu');
      const desc    = interaction.options.getString('description') || '';
      const slots   = interaction.options.getInteger('joueurs') ?? 4;
      const dureeh  = interaction.options.getInteger('duree') ?? 3;

      const result = await LFGService.createPost({
        channel: interaction.channel,
        discordId: interaction.user.id,
        game, description: desc, slots, durationH: dureeh,
      });
      if (result.error === 'existing') {
        return interaction.editReply({ embeds: [embedBuilder.error('LFG existant', 'Tu as déjà un LFG ouvert. Ferme-le d\'abord avec le bouton 🔴.')] });
      }
      // L'annonce est déjà postée dans le salon — on efface juste le "réfléchit…"
      return interaction.deleteReply().catch(() =>
        interaction.editReply({ content: '✅ Annonce LFG postée !' }).catch(() => {}));
    }

    if (sub === 'liste') {
      try { await interaction.deferReply(); } catch { return; }
      const game  = interaction.options.getString('jeu');
      const posts = await LFGRepository.getActive(game);

      if (!posts.length) {
        return interaction.editReply({ embeds: [embedBuilder.error('Aucun LFG', 'Pas d\'annonce active en ce moment. Crée la tienne avec `/lfg creer` !')] });
      }

      const lines = posts.map(p => {
        const spots = p.slots - p.players.length;
        return `🎮 **${p.game}** — ${spots} place${spots>1?'s':''} · <@${p.discordId}> · \`${p._id}\`\n${p.description ? `> ${p.description}` : ''}`;
      });

      return interaction.editReply({
        embeds: [embedBuilder.base(0x2ecc71)
          .setTitle('📋 Annonces LFG actives')
          .setDescription(lines.join('\n\n'))
          .setFooter({ text: 'Clique sur le bouton Rejoindre dans l\'annonce pour rejoindre' })],
      });
    }
  },

  // Handler boutons (appelé depuis interactionCreate)
  async handleButton(interaction) {
    const [, action, postId] = interaction.customId.split('_');

    if (action === 'join') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      const result = await LFGRepository.join(postId, interaction.user.id);
      if (result?.error === 'already_in') return interaction.editReply({ embeds: [embedBuilder.error('LFG', 'Tu es déjà dans ce groupe.')] });
      if (result?.error === 'full')       return interaction.editReply({ embeds: [embedBuilder.error('LFG', 'Le groupe est complet.')] });
      if (result?.error === 'closed')     return interaction.editReply({ embeds: [embedBuilder.error('LFG', 'Ce LFG est fermé.')] });

      if (result.full) {
        try { require('../../services/NexusBus').publish('lfg.filled', { guildId: interaction.guild?.id || null, actors: [interaction.user.id], channelId: interaction.channelId, data: { game: result.post.game } }); } catch {}
      }

      // Mettre à jour le message original
      try {
        const embed = lfgEmbed(result.post);
        const row   = lfgRow(postId, result.full);
        await interaction.message.edit({ embeds: [embed], components: [row] });
      } catch {}

      return interaction.editReply({ embeds: [embedBuilder.success('Rejoint !', `Tu as rejoint le LFG **${result.post.game}** !`)] });
    }

    if (action === 'close') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      const post = await LFGRepository.getUserActive(interaction.user.id);
      if (!post || post._id.toString() !== postId) {
        return interaction.editReply({ embeds: [embedBuilder.error('LFG', 'Tu n\'es pas le créateur de ce LFG.')] });
      }
      await LFGRepository.closeMany([postId]);
      try {
        const updatedPost = { ...post.toObject(), closed: true };
        await interaction.message.edit({ embeds: [lfgEmbed(updatedPost)], components: [lfgRow(postId, true)] });
      } catch {}
      return interaction.editReply({ embeds: [embedBuilder.success('LFG fermé', 'Ton annonce LFG a été fermée.')] });
    }
  },
};
