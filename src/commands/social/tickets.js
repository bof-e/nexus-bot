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
      const staffRoleId = await UserRepository.getSetting('staff_role_id');

      try {
        const ticketChannel = await guild.channels.create({
          name: `ticket-${user.username}`,
          type: ChannelType.GuildText,
          parent: categoryId || null,
          permissionOverwrites: [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
            ...(staffRoleId ? [{ id: staffRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }] : []),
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

        await ticketChannel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } });

        // Tickets assistés : au premier message du membre, la KB propose une
        // réponse adaptée au contenu réel du ticket (pas une requête générique).
        try {
          const Features = require('../../services/ai/Features');
          if (await Features.isEnabled('tickets_ia')) {
            (async () => {
              try {
                const first = await ticketChannel.awaitMessages({
                  filter: m => m.author.id === user.id && !m.author.bot,
                  max: 1, time: 15 * 60_000, errors: ['ignore'],
                });
                const problem = first.first();
                if (!problem) return;
                const query = (problem.cleanContent || problem.content || '').slice(0, 300) || 'aide';
                const MemoryService = require('../../services/MemoryService');
                const hits = MemoryService.memoryEnabled()
                  ? await MemoryService.search({ guildId: guild.id, kind: 'kb_chunk', query, requesterId: user.id }).catch(() => [])
                  : [];
                if (!hits?.length) return;
                const sug = hits.slice(0, 2).map(h => `• ${h.text}${h.source ? ` _(${h.source})_` : ''}`).join('\n');
                const kbRow = new ActionRowBuilder().addComponents(
                  new ButtonBuilder().setCustomId('ticket_kb_ok').setLabel('Ça répond à ma question').setStyle(ButtonStyle.Success).setEmoji('✅'),
                  new ButtonBuilder().setCustomId('ticket_kb_human').setLabel('Parler à un humain').setStyle(ButtonStyle.Primary).setEmoji('🙋'),
                );
                await ticketChannel.send({
                  embeds: [embedBuilder.base(0x95A5A6)
                    .setTitle('🤖 Suggestion Nexus')
                    .setDescription(`Voici ce que la base de connaissance propose :\n\n${sug}\n\n_Ça ne remplace pas un humain — si ça ne répond pas, un modo arrive._`)],
                  components: [kbRow],
                  allowedMentions: { parse: [] },
                }).catch(() => {});
              } catch {}
            })();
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
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
        return interaction.reply({ content: 'Réservé à la modération.', flags: MessageFlags.Ephemeral });
      }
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

    // ── Suggestion KB : résolue par l'auteur ou escalade humaine ──────────
    if (customId === 'ticket_kb_ok' || customId === 'ticket_kb_human') {
      const ticket = await TicketRepository.findByChannel(channel.id);
      if (!ticket || ticket.userId !== user.id) {
        return interaction.reply({ content: 'Réservé au créateur du ticket.', flags: MessageFlags.Ephemeral });
      }
      if (customId === 'ticket_kb_ok') {
        return interaction.update({
          content: '✅ Parfait — content que la suggestion ait suffi. Un modo peut clôturer le ticket.',
          embeds: [], components: [],
        }).catch(() => {});
      }
      // ticket_kb_human : remonte la demande dans le salon + les logs
      await channel.send(`🙋 <@${user.id}> demande à parler à un humain — un modo va passer.`).catch(() => {});
      try {
        const logChannelId = await UserRepository.getSetting('log_channel');
        const logChannel = logChannelId ? await guild.channels.fetch(logChannelId).catch(() => null) : null;
        if (logChannel?.isTextBased()) {
          await logChannel.send({
            content: `🙋 **Escalade ticket** : <@${user.id}> dans <#${channel.id}> demande un humain.`,
            allowedMentions: { parse: [] },
          }).catch(() => {});
        }
      } catch {}
      return interaction.reply({ content: 'Un modo a été notifié.', flags: MessageFlags.Ephemeral });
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
              content: `🔒 **Ticket Fermé** : ${channel.name}\n👤 **Ouvert par** : <@${ticket?.userId || 'inconnu'}>\n✋ **Pris en charge par** : <@${ticket?.claimedBy || 'Personne'}>`,
              files: [attachment]
            });
          }
        } catch (e) {
          logger.error(`[Ticket] Erreur transcript : ${e.message}`);
        }
      }

      // Résumé de fermeture (3 lignes) → logs fichier ET salon de logs Discord
      try {
        const LLMService = require('../../services/ai/LLMService');
        const summary = await LLMService.generateOnce({
          system: 'Résume ce ticket support en 3 lignes max : demande, réponse apportée, statut.',
          prompt: `<transcript>\n${transcript.slice(-8000)}\n</transcript>`,
          tier: 'chat', allowFallback: false,
        }).catch(() => null);
        if (summary) {
          const clean = summary.replace(/\n/g, ' | ').slice(0, 1500);
          logger.info(`[Ticket] Résumé fermeture ${channel.name} : ${clean}`);
          const logChannelId2 = await UserRepository.getSetting('log_channel');
          const logChannel2 = logChannelId2 ? await guild.channels.fetch(logChannelId2).catch(() => null) : null;
          if (logChannel2?.isTextBased()) {
            await logChannel2.send({
              content: `📝 **Résumé ticket** ${channel.name} :\n${clean}`,
              allowedMentions: { parse: [] },
            }).catch(() => {});
          }
        }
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
