const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags } = require('discord.js');
const TicketRepository = require('../../database/TicketRepository');
const UserRepository = require('../../database/UserRepository');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Gestion du système de tickets')
    .addSubcommand(sub =>
      sub.setName('setup')
        .setDescription('Envoie le message de création de ticket (Admin)')
        .addChannelOption(opt => opt.setName('salon').setDescription('Salon où envoyer le message').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'setup') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: '❌ Permission insuffisante.', flags: MessageFlags.Ephemeral });
      }

      const channel = interaction.options.getChannel('salon');
      const embed = embedBuilder.base(0x3498DB)
        .setTitle('🎫 Support Nexus')
        .setDescription('Besoin d\'aide ou envie de signaler un problème ?\nClique sur le bouton ci-dessous pour ouvrir un ticket privé avec l\'équipe de modération.')
        .setFooter({ text: 'Nexus Support System' });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket_open')
          .setLabel('Ouvrir un ticket')
          .setEmoji('🎫')
          .setStyle(ButtonStyle.Primary)
      );

      await channel.send({ embeds: [embed], components: [row] });
      return interaction.reply({ content: '✅ Système de ticket configuré !', flags: MessageFlags.Ephemeral });
    }
  },

  async handleButton(interaction) {
    const { customId, guild, user, channel } = interaction;

    // ── Ouvrir un ticket ───────────────────────────────────────────────────
    if (customId === 'ticket_open') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const existing = await TicketRepository.getUserActiveTicket(user.id, guild.id);
      if (existing) {
        return interaction.editReply({ content: `❌ Tu as déjà un ticket ouvert : <#${existing.channelId}>` });
      }

      // Récupérer la catégorie de tickets dans les settings
      const categoryId = await UserRepository.getSetting('ticket_category_id');

      try {
        const ticketChannel = await guild.channels.create({
          name: `ticket-${user.username}`,
          type: ChannelType.GuildText,
          parent: categoryId || null,
          permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
            // On suppose qu'un rôle modérateur existe ou on donne accès à ManageMessages
          ],
        });

        await TicketRepository.create(guild.id, user.id, ticketChannel.id);

        const embed = embedBuilder.base(0x3498DB)
          .setTitle('🎫 Nouveau Ticket')
          .setDescription(`Bonjour <@${user.id}>, l'équipe de modération a été prévenue.\nExplique ton problème en détail en attendant une réponse.`)
          .addFields(
            { name: 'Utilisateur', value: `<@${user.id}>`, inline: true },
            { name: 'ID', value: user.id, inline: true }
          );

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('ticket_claim').setLabel('Prendre en charge').setStyle(ButtonStyle.Success).setEmoji('✋'),
          new ButtonBuilder().setCustomId('ticket_close').setLabel('Fermer').setStyle(ButtonStyle.Danger).setEmoji('🔒')
        );

        await ticketChannel.send({ content: '@here', embeds: [embed], components: [row] });

        // Tickets assistés : suggestion KB depuis la base de connaissance
        try {
          const Features = require('../../services/ai/Features');
          if (await Features.isEnabled('tickets_ia')) {
            const MemoryService = require('../../services/MemoryService');
            const hits = MemoryService.memoryEnabled()
              ? await MemoryService.search({ guildId: guild.id, kind: 'kb_chunk', query: 'aide problème ticket', requesterId: user.id }).catch(() => [])
              : [];
            if (hits?.length) {
              const sug = hits.slice(0, 2).map(h => `• ${h.text}${h.source ? ` _(${h.source})_` : ''}`).join('\n');
              await ticketChannel.send({
                embeds: [embedBuilder.base(0x95A5A6)
                  .setTitle('🤖 Suggestion Nexus')
                  .setDescription(`Avant d'attendre un modo, voici ce que la base de connaissance propose :\n\n${sug}\n\n_Ça ne remplace pas un humain — si ça ne répond pas, un modo arrive._`)],
                allowedMentions: { parse: [] },
              }).catch(() => {});
            }
          }
        } catch {}

        return interaction.editReply({ content: `✅ Ticket ouvert ! Rendez-vous ici : <#${ticketChannel.id}>` });
      } catch (err) {
        logger.error(`[Ticket] Erreur création : ${err.message}`);
        return interaction.editReply({ content: '❌ Erreur lors de la création du ticket.' });
      }
    }

    // ── Prendre en charge ──────────────────────────────────────────────────
    if (customId === 'ticket_claim') {
      const ticket = await TicketRepository.findByChannel(channel.id);
      if (!ticket) return interaction.reply({ content: 'Erreur : Ticket introuvable en base.', flags: MessageFlags.Ephemeral });
      if (ticket.status !== 'open') return interaction.reply({ content: 'Ce ticket est déjà pris en charge.', flags: MessageFlags.Ephemeral });

      await TicketRepository.claim(channel.id, user.id);

      const embed = interaction.message.embeds[0];
      const newEmbed = embedBuilder.base(0x2ECC71)
        .setTitle(embed.title)
        .setDescription(embed.description)
        .addFields(embed.fields)
        .addFields({ name: 'Pris en charge par', value: `<@${user.id}>`, inline: true });

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_claim').setLabel('Pris en charge').setStyle(ButtonStyle.Secondary).setDisabled(true),
        new ButtonBuilder().setCustomId('ticket_close').setLabel('Fermer').setStyle(ButtonStyle.Danger).setEmoji('🔒')
      );

      await interaction.update({ embeds: [newEmbed], components: [row] });
      return channel.send({ content: `✋ <@${user.id}> a pris en charge ce ticket.` });
    }

    // ── Fermer le ticket ───────────────────────────────────────────────────
    if (customId === 'ticket_close') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const ticket = await TicketRepository.findByChannel(channel.id);
      await TicketRepository.close(channel.id);

      // Transcription simple
      const messages = await channel.messages.fetch({ limit: 100 });
      const transcript = messages.reverse().map(m =>
        `[${new Date(m.createdAt).toLocaleString()}] ${m.author.username}: ${m.content}`
      ).join('\n');

      const logChannelId = await UserRepository.getSetting('log_channel');
      if (logChannelId) {
        try {
          const logChannel = await guild.channels.fetch(logChannelId).catch(() => null);
          if (logChannel?.isTextBased()) {
            const attachment = { attachment: Buffer.from(transcript, 'utf-8'), name: `transcript-${channel.name}.txt` };
            await logChannel.send({
              content: `🔒 **Ticket Fermé** : ${channel.name}\n👤 **Ouvert par** : <@${ticket.userId}>\n✋ **Pris en charge par** : <@${ticket.claimedBy || 'Personne'}>`,
              files: [attachment]
            });
          }
        } catch (e) {
          logger.error(`[Ticket] Erreur transcript : ${e.message}`);
        }
      }

      // Résumé de fermeture (3 lignes) dans les logs
      try {
        const LLMService = require('../../services/ai/LLMService');
        const summary = await LLMService.generateOnce({
          system: 'Résume ce ticket support en 3 lignes max : demande, réponse apportée, statut.',
          prompt: `<transcript>\n${transcript.slice(-8000)}\n</transcript>`,
          tier: 'chat', allowFallback: true,
        }).catch(() => null);
        if (summary) logger.info(`[Ticket] Résumé fermeture ${channel.name} : ${summary.replace(/\n/g, ' | ')}`);
      } catch {}

      await channel.send('🔒 Fermeture du ticket dans 5 secondes...');
      await interaction.editReply({ content: '🔒 Ticket fermé — le salon sera supprimé dans 5 secondes.' }).catch(() => {});
      setTimeout(async () => {
        try {
          await channel.delete();
        } catch (err) {
          logger.error(`[Ticket] Erreur suppression channel : ${err.message}`);
        }
      }, 5000);
    }
  },
};
