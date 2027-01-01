const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ChannelType } = require('discord.js');
const RSSFeedRepository = require('../../database/RSSFeedRepository');
const RSSService = require('../../services/RSSService');
const UserRepository = require('../../database/UserRepository');
const RateLimiter = require('../../services/ai/RateLimiter');
const embedBuilder = require('../../utils/embedBuilder');
const config = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rss')
    .setDescription('Gérer les flux RSS de jeux et leurs résumés IA (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand(sub =>
      sub.setName('ajouter')
        .setDescription('Ajouter ou mettre à jour un flux RSS de jeu')
        .addStringOption(o => o.setName('jeu').setDescription('Nom du jeu (ex: Valorant, Warframe)').setRequired(true).setMaxLength(60))
        .addStringOption(o => o.setName('url').setDescription('URL RSS/Atom, lien Steam ou steam:<appId>').setRequired(true).setMaxLength(300))
        .addChannelOption(o => o.setName('salon').setDescription('Salon dédié pour ce jeu (optionnel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    )
    .addSubcommand(sub =>
      sub.setName('supprimer')
        .setDescription('Supprimer un flux RSS')
        .addStringOption(o => o.setName('jeu').setDescription('Nom du jeu').setRequired(true).setAutocomplete(true))
    )
    .addSubcommand(sub =>
      sub.setName('basculer')
        .setDescription('Activer ou désactiver un jeu précis')
        .addStringOption(o => o.setName('jeu').setDescription('Nom du jeu').setRequired(true).setAutocomplete(true))
        .addBooleanOption(o => o.setName('actif').setDescription('Activer ce flux ?').setRequired(true))
    )
    .addSubcommand(sub =>
      sub.setName('lister')
        .setDescription('Lister tous les flux RSS configurés et leur état')
    )
    .addSubcommand(sub =>
      sub.setName('verifier')
        .setDescription('Vérifier immédiatement les flux RSS et publier les nouveautés')
        .addStringOption(o => o.setName('jeu').setDescription('Jeu précis (vide = tous)').setRequired(false).setAutocomplete(true))
    )
    .addSubcommand(sub =>
      sub.setName('salon')
        .setDescription('Définir le salon par défaut des annonces RSS')
        .addChannelOption(o => o.setName('salon').setDescription('Salon textuel').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    )
    .addSubcommand(sub =>
      sub.setName('resumer')
        .setDescription('Résumer via IA la dernière actualité d\'un jeu suivi')
        .addStringOption(o => o.setName('jeu').setDescription('Nom du jeu').setRequired(true).setAutocomplete(true))
    ),

  async autocomplete(interaction) {
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    await RSSService.ensureSeeded().catch(() => {});
    const feeds = await RSSFeedRepository.findAll().catch(() => []);
    const choices = feeds
      .filter(f => f.gameName.toLowerCase().includes(focused))
      .slice(0, 25)
      .map(f => ({ name: f.gameName, value: f.gameName }));
    await interaction.respond(choices).catch(() => {});
  },

  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand();
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    await RSSService.ensureSeeded().catch(() => {});

    if (sub === 'ajouter') {
      const jeu = interaction.options.getString('jeu').trim();
      const rawUrl = interaction.options.getString('url').trim();
      const salon = interaction.options.getChannel('salon');

      const check = await RSSService.validateFeed(rawUrl);
      if (!check.ok) {
        return interaction.editReply({
          embeds: [embedBuilder.error('Flux RSS invalide', check.reason)],
        });
      }

      const { feed, created } = await RSSFeedRepository.upsertFeed({
        gameName: jeu,
        url: check.url,
        channelId: salon?.id || null,
        addedBy: interaction.user.id,
        enabled: true,
      });

      const latestInfo = check.latest
        ? `\n📰 Dernier article détecté : **${check.latest.title.slice(0, 120)}**`
        : '\n_(Aucun article dans le flux pour l\'instant)_';

      return interaction.editReply({
        embeds: [embedBuilder.success(
          created ? 'Flux RSS ajouté' : 'Flux RSS mis à jour',
          `**${feed.gameName}** → \`${feed.url}\`` +
          (feed.channelId ? `\n📌 Salon dédié : <#${feed.channelId}>` : '') +
          latestInfo +
          '\n\n💡 Lance `/rss verifier` pour publier immédiatement la dernière actualité.'
        )],
      });
    }

    if (sub === 'supprimer') {
      const jeu = interaction.options.getString('jeu').trim();
      const deleted = await RSSFeedRepository.deleteByGame(jeu);
      if (!deleted) {
        return interaction.editReply({ embeds: [embedBuilder.error('Flux introuvable', `Aucun flux configuré pour **${jeu}**.`)] });
      }
      return interaction.editReply({
        embeds: [embedBuilder.success('Flux supprimé', `Le suivi RSS de **${deleted.gameName}** a été supprimé.`)],
      });
    }

    if (sub === 'basculer') {
      const jeu = interaction.options.getString('jeu').trim();
      const actif = interaction.options.getBoolean('actif');
      const updated = await RSSFeedRepository.setEnabled(jeu, actif);
      if (!updated) {
        return interaction.editReply({ embeds: [embedBuilder.error('Flux introuvable', `Aucun flux configuré pour **${jeu}**.`)] });
      }
      return interaction.editReply({
        embeds: [embedBuilder.success(
          'Flux mis à jour',
          `**${updated.gameName}** est maintenant **${actif ? 'activé ✅' : 'désactivé ❌'}**.`
        )],
      });
    }

    if (sub === 'salon') {
      const salon = interaction.options.getChannel('salon');
      if (!salon?.isTextBased()) {
        return interaction.editReply({ embeds: [embedBuilder.error('Salon invalide', 'Choisis un salon textuel.')] });
      }
      await UserRepository.setSetting('update_channel_id', salon.id);
      return interaction.editReply({
        embeds: [embedBuilder.success('Salon RSS configuré', `Les mises à jour RSS seront publiées dans <#${salon.id}>.`)],
      });
    }

    if (sub === 'lister') {
      const feeds = await RSSFeedRepository.findAll();
      const globalEnabled = (await UserRepository.getSetting('rss_enabled')) !== '0';
      const defaultChannel = await UserRepository.getSetting('update_channel_id') || config.channels.updates;

      if (!feeds.length) {
        return interaction.editReply({
          embeds: [embedBuilder.base(embedBuilder.COLORS.info)
            .setTitle('📰 Flux RSS')
            .setDescription('Aucun flux configuré. Ajoutes-en un avec `/rss ajouter`.')],
        });
      }

      const lines = feeds.map(f => {
        const state = f.enabled ? '✅' : '❌';
        const ch = f.channelId ? `<#${f.channelId}>` : (defaultChannel ? `<#${defaultChannel}>` : '_non configuré_');
        const last = f.lastUpdateTime ? `<t:${Math.floor(f.lastUpdateTime / 1000)}:R>` : '_jamais_';
        const err = f.lastError ? `\n  ⚠️ ${f.lastError.slice(0, 100)}` : '';
        return `${state} **${f.gameName}** · ${ch} · MàJ : ${last}\n  \`${f.url}\`${err}`;
      });

      return interaction.editReply({
        embeds: [embedBuilder.base(embedBuilder.COLORS.info)
          .setTitle('📰 Flux RSS configurés')
          .setDescription(
            `**Interrupteur global (/autopost rss) :** ${globalEnabled ? '✅ Actif' : '❌ En pause'}\n` +
            `**Salon par défaut :** ${defaultChannel ? `<#${defaultChannel}>` : '_non configuré (/rss salon)_'}\n\n` +
            lines.join('\n\n').slice(0, 3500)
          )],
      });
    }

    if (sub === 'verifier') {
      const jeu = interaction.options.getString('jeu')?.trim() || null;
      const res = await RSSService.checkAll(client, jeu);
      if (jeu && res.checked === 0) {
        return interaction.editReply({ embeds: [embedBuilder.error('Flux introuvable', `Aucun flux configuré pour **${jeu}**.`)] });
      }
      return interaction.editReply({
        embeds: [embedBuilder.success(
          'Vérification RSS terminée',
          `🔍 **${res.checked}** flux vérifié(s) · 📢 **${res.published}** publication(s) · ⚠️ **${res.errors}** erreur(s).`
        )],
      });
    }

    if (sub === 'resumer') {
      const rl = RateLimiter.consumeUserQuota(interaction.user.id);
      if (!rl.ok) {
        return interaction.editReply({
          embeds: [embedBuilder.error('Quota IA', rl.reason === 'daily_limit' ? RateLimiter.dailyLimitMessage() : 'Patiente quelques secondes.')],
        });
      }
      const jeu = interaction.options.getString('jeu').trim();
      const res = await RSSService.summarizeLatest(jeu);
      if (!res.ok) {
        return interaction.editReply({ embeds: [embedBuilder.error('Résumé RSS', res.reason)] });
      }
      return interaction.editReply({
        embeds: [embedBuilder.gameUpdate(res.gameName, res.meta.title, res.meta.link, res.summary)
          .setFooter({ text: res.usedAI ? 'Résumé généré par IA · /rss resumer' : 'Extrait brut (IA indisponible)' })],
      });
    }
  },
};
