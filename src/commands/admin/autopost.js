const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const UserRepository     = require('../../database/UserRepository');
const ReminderRepository = require('../../database/ReminderRepository');
const embedBuilder       = require('../../utils/embedBuilder');
const logger             = require('../../utils/logger');

// ─── Helpers ────────────────────────────────────────────────────────────────

async function getFlags() {
  const [recap, rss, notif, reminder, topGames] = await Promise.all([
    UserRepository.getSetting('recap_enabled'),
    UserRepository.getSetting('rss_enabled'),
    UserRepository.getSetting('notifications_enabled'),
    ReminderRepository.get(),
    UserRepository.getSetting('top_games_enabled'),
  ]);
  return {
    recap:   recap  !== '0',   // défaut : actif
    rss:     rss    !== '0',   // défaut : actif
    notif:   notif  !== '0',   // défaut : actif
    rappel:  reminder?.enabled ?? false,
    rappelMsg: reminder?.message ?? '—',
    rappelExp: reminder?.expiresAt ?? null,
    topjeux: topGames !== '0', // défaut : actif
  };
}

function statusEmoji(on) { return on ? '✅' : '❌'; }

// ─── Commande ───────────────────────────────────────────────────────────────

module.exports = {
  data: new SlashCommandBuilder()
    .setName('autopost')
    .setDescription('Gérer les messages automatiques du bot (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

    // /autopost status
    .addSubcommand(sub =>
      sub.setName('status')
        .setDescription('Voir l\'état de tous les messages automatiques')
    )

    // /autopost recap
    .addSubcommand(sub =>
      sub.setName('recap')
        .setDescription('Activer ou désactiver le récap XP automatique (toutes les 6h)')
        .addStringOption(opt =>
          opt.setName('action')
            .setDescription('On ou Off')
            .setRequired(true)
            .addChoices(
              { name: '✅ Activer',   value: 'on'  },
              { name: '❌ Désactiver', value: 'off' }
            )
        )
    )

    // /autopost rss
    .addSubcommand(sub =>
      sub.setName('rss')
        .setDescription('Activer ou désactiver les mises à jour RSS (patch notes jeux)')
        .addStringOption(opt =>
          opt.setName('action')
            .setDescription('On ou Off')
            .setRequired(true)
            .addChoices(
              { name: '✅ Activer',   value: 'on'  },
              { name: '❌ Désactiver', value: 'off' }
            )
        )
    )

    // /autopost notif
    .addSubcommand(sub =>
      sub.setName('notif')
        .setDescription('Activer ou désactiver les notifications de présence (gaming)')
        .addStringOption(opt =>
          opt.setName('action')
            .setDescription('On ou Off')
            .setRequired(true)
            .addChoices(
              { name: '✅ Activer',   value: 'on'  },
              { name: '❌ Désactiver', value: 'off' }
            )
        )
    )

    // /autopost rappel
    .addSubcommand(sub =>
      sub.setName('rappel')
        .setDescription('Activer, désactiver ou modifier les rappels planifiés')
        .addStringOption(opt =>
          opt.setName('action')
            .setDescription('On, Off ou Modifier le message')
            .setRequired(true)
            .addChoices(
              { name: '✅ Activer',             value: 'on'  },
              { name: '❌ Désactiver',          value: 'off' },
              { name: '✏️ Modifier le message', value: 'set' }
            )
        )
        .addStringOption(opt =>
          opt.setName('message')
            .setDescription('Nouveau message de rappel (max 500 caractères) — avec action=set')
            .setMaxLength(500)
        )
    )

    // /autopost topjeux
    .addSubcommand(sub =>
      sub.setName('topjeux')
        .setDescription('Activer ou désactiver le Top 5 des jeux (quotidien à minuit)')
        .addStringOption(opt =>
          opt.setName('action')
            .setDescription('On ou Off')
            .setRequired(true)
            .addChoices(
              { name: '✅ Activer',   value: 'on'  },
              { name: '❌ Désactiver', value: 'off' }
            )
        )
    ),

  // ─── Execute ──────────────────────────────────────────────────────────────

  async execute(interaction) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const sub    = interaction.options.getSubcommand();
    const action = interaction.options.getString('action'); // null pour 'status'

    // ── /autopost status ────────────────────────────────────────────────────
    if (sub === 'status') {
      const f = await getFlags();

      const rappelValue = f.rappel
        ? `✅ Actif — expire <t:${Math.floor(f.rappelExp / 1000)}:R>\n*"${f.rappelMsg}"*`
        : '❌ Inactif';

      const embed = embedBuilder.base(embedBuilder.COLORS.gaming)
        .setTitle('📬 Messages automatiques — état actuel')
        .setDescription('Utilise `/autopost <type> on/off` pour modifier.')
        .addFields(
          {
            name: `${statusEmoji(f.recap)} Récap XP`,
            value: 'Temps de jeu récent toutes les 6h' + (f.recap ? '' : '\n*Désactivé*'),
            inline: true,
          },
          {
            name: `${statusEmoji(f.rss)} Mises à jour RSS`,
            value: 'Patch notes jeux (vérif. toutes les heures)' + (f.rss ? '' : '\n*Désactivé*'),
            inline: true,
          },
          { name: '\u200b', value: '\u200b', inline: false }, // séparateur
          {
            name: `${statusEmoji(f.notif)} Notifs de présence`,
            value: 'Messages quand un membre lance un jeu' + (f.notif ? '' : '\n*Désactivé*'),
            inline: true,
          },
          {
            name: `${statusEmoji(f.rappel)} Rappels planifiés`,
            value: rappelValue,
            inline: true,
          },
          {
            name: `${statusEmoji(f.topjeux)} Top 5 des jeux`,
            value: 'Classement quotidien des jeux les plus joués (minuit)' + (f.topjeux ? '' : '\n*Désactivé*'),
            inline: true,
          },
        )
        .setFooter({ text: 'Nexus · /autopost <type> on/off pour modifier' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    }

    // ── /autopost recap ──────────────────────────────────────────────────────
    if (sub === 'recap') {
      const on = action === 'on';
      await UserRepository.setSetting('recap_enabled', on ? '1' : '0');
      logger.info('[Autopost] Récap ' + (on ? 'activé' : 'désactivé') + ' par ' + interaction.user.username);
      return interaction.editReply({
        embeds: [on
          ? embedBuilder.success('Récap activé', '📊 Le temps de jeu récent sera posté automatiquement toutes les 6h.')
          : embedBuilder.error('Récap désactivé', '📊 Le récap automatique est maintenant off.')],
      });
    }

    // ── /autopost rss ────────────────────────────────────────────────────────
    if (sub === 'rss') {
      const on = action === 'on';
      await UserRepository.setSetting('rss_enabled', on ? '1' : '0');
      logger.info('[Autopost] RSS ' + (on ? 'activé' : 'désactivé') + ' par ' + interaction.user.username);
      return interaction.editReply({
        embeds: [on
          ? embedBuilder.success('RSS activé', '📰 Les mises à jour de patch notes seront postées automatiquement.')
          : embedBuilder.error('RSS désactivé', '📰 Les mises à jour RSS sont maintenant off.')],
      });
    }

    // ── /autopost notif ──────────────────────────────────────────────────────
    if (sub === 'notif') {
      const on = action === 'on';
      await UserRepository.setSetting('notifications_enabled', on ? '1' : '0');
      logger.info('[Autopost] Notifs présence ' + (on ? 'activées' : 'désactivées') + ' par ' + interaction.user.username);
      return interaction.editReply({
        embeds: [on
          ? embedBuilder.success('Notifications activées', '🔔 Les membres verront quand quelqu\'un lance un jeu.')
          : embedBuilder.error('Notifications désactivées', '🔕 Les notifications de présence sont maintenant off.')],
      });
    }

    // ── /autopost rappel ─────────────────────────────────────────────────────
    if (sub === 'rappel') {
      const reminder = await ReminderRepository.get();

      if (action === 'set') {
        const msg = interaction.options.getString('message');
        if (!msg) {
          return interaction.editReply({
            embeds: [embedBuilder.error('Rappel', 'Précise le nouveau message avec l\'option `message` (max 500 caractères).')],
          });
        }
        await ReminderRepository.update({ message: msg });
        logger.info('[Autopost] Message rappel mis à jour par ' + interaction.user.username);
        return interaction.editReply({
          embeds: [embedBuilder.success('Message mis à jour', `Nouveau message de rappel :\n"${msg}"`)],
        });
      }

      const on = action === 'on';

      if (on) {
        await ReminderRepository.update({
          enabled:   true,
          expiresAt: Date.now() + 24 * 3600_000,
          message:   reminder?.message ?? 'Rappel : préparez-vous pour une session !',
        });
        logger.info('[Autopost] Rappels activés par ' + interaction.user.username);
        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Rappels activés',
            '⏰ Les rappels sont maintenant actifs pour 24h.\n' +
            '*Message : "' + (reminder?.message ?? 'Rappel : préparez-vous pour une session !') + '"*\n\n' +
            'Modifie le message avec /rappel set.'
          )],
        });
      } else {
        await ReminderRepository.update({ enabled: false, expiresAt: null });
        logger.info('[Autopost] Rappels désactivés par ' + interaction.user.username);
        return interaction.editReply({
          embeds: [embedBuilder.error('Rappels désactivés', '⏰ Les rappels automatiques sont maintenant off.')],
        });
      }
    }

    // ── /autopost topjeux ────────────────────────────────────────────────────
    if (sub === 'topjeux') {
      const on = action === 'on';
      await UserRepository.setSetting('top_games_enabled', on ? '1' : '0');
      logger.info('[Autopost] Top jeux ' + (on ? 'activé' : 'désactivé') + ' par ' + interaction.user.username);
      return interaction.editReply({
        embeds: [on
          ? embedBuilder.success('Top 5 des jeux activé', '📈 Le classement quotidien des jeux sera posté à minuit.')
          : embedBuilder.error('Top 5 des jeux désactivé', '📈 Le classement quotidien est maintenant off.')],
      });
    }
  },
};
