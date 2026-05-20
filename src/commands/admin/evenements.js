const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const EventConfig        = require('../../database/models/EventConfig');
const RandomEventService = require('../../services/RandomEventService');
const embedBuilder       = require('../../utils/embedBuilder');

const EVENT_CHOICES = [
  { name: '⚡ XP Rush',         value: 'xp_rush'        },
  { name: '💰 Pluie de Coins',  value: 'pluie_de_coins' },
  { name: '🧠 Quiz Flash',      value: 'quiz_flash'     },
  { name: '💀 Boss Raid',       value: 'boss_raid'      },
  { name: '🎁 Coffre Mystère',  value: 'coffre_mystere' },
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('evenements')
    .setDescription('Gérer les événements aléatoires du serveur (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

    // ── /evenements liste ─────────────────────────────────────────────────
    .addSubcommand(sub =>
      sub.setName('liste').setDescription('Voir tous les événements et leur état')
    )

    // ── /evenements activer ───────────────────────────────────────────────
    .addSubcommand(sub =>
      sub.setName('activer')
        .setDescription('Activer un événement aléatoire')
        .addStringOption(opt =>
          opt.setName('evenement').setDescription('Événement à activer')
            .setRequired(true).addChoices(...EVENT_CHOICES)
        )
    )

    // ── /evenements desactiver ────────────────────────────────────────────
    .addSubcommand(sub =>
      sub.setName('desactiver')
        .setDescription('Désactiver un événement aléatoire')
        .addStringOption(opt =>
          opt.setName('evenement').setDescription('Événement à désactiver')
            .setRequired(true).addChoices(...EVENT_CHOICES)
        )
    )

    // ── /evenements configurer ────────────────────────────────────────────
    .addSubcommand(sub =>
      sub.setName('configurer')
        .setDescription('Configurer un événement (intervalle, salon)')
        .addStringOption(opt =>
          opt.setName('evenement').setDescription('Événement à configurer')
            .setRequired(true).addChoices(...EVENT_CHOICES)
        )
        .addChannelOption(opt =>
          opt.setName('salon').setDescription('Salon où envoyer cet événement (laisser vide = salon général)').setRequired(false)
        )
        .addIntegerOption(opt =>
          opt.setName('intervalle_min').setDescription('Délai minimum entre deux déclenchements (heures)')
            .setMinValue(1).setMaxValue(168).setRequired(false)
        )
        .addIntegerOption(opt =>
          opt.setName('intervalle_max').setDescription('Délai maximum entre deux déclenchements (heures)')
            .setMinValue(1).setMaxValue(168).setRequired(false)
        )
    )

    // ── /evenements forcer ────────────────────────────────────────────────
    .addSubcommand(sub =>
      sub.setName('forcer')
        .setDescription('Déclencher un événement immédiatement (test)')
        .addStringOption(opt =>
          opt.setName('evenement').setDescription('Événement à forcer')
            .setRequired(true).addChoices(...EVENT_CHOICES)
        )
        .addChannelOption(opt =>
          opt.setName('salon').setDescription('Salon cible (optionnel, sinon utilise le salon configuré)').setRequired(false)
        )
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    // ── liste ──────────────────────────────────────────────────────────────
    if (sub === 'liste') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

      const configs = await EventConfig.find({});
      const cfgMap  = Object.fromEntries(configs.map(c => [c.eventId, c]));
      const events  = RandomEventService.getAllEvents();

      const lines = Object.values(events).map(ev => {
        const cfg = cfgMap[ev.id];
        const status = cfg?.enabled ? '🟢 Actif' : '🔴 Inactif';
        const interval = cfg ? `${cfg.minIntervalH}h – ${cfg.maxIntervalH}h` : '—';
        const salon = cfg?.channelId ? `<#${cfg.channelId}>` : '_(général par défaut)_';
        const lastFired = cfg?.lastTriggeredAt
          ? `<t:${Math.floor(cfg.lastTriggeredAt / 1000)}:R>`
          : '_Jamais_';

        return (
          `**${ev.label}** — ${status}\n` +
          `┣ ${ev.description}\n` +
          `┣ ⏱️ Intervalle : \`${interval}\` · 📢 Salon : ${salon}\n` +
          `┗ 🕐 Dernier déclenchement : ${lastFired}`
        );
      });

      const activeCount = configs.filter(c => c.enabled).length;

      return interaction.editReply({
        embeds: [
          embedBuilder.base(embedBuilder.COLORS.info)
            .setTitle('🎲 Événements Aléatoires — Tableau de bord')
            .setDescription(
              `**${activeCount}/${Object.keys(events).length}** événement(s) actif(s)\n\n` +
              lines.join('\n\n')
            )
            .setFooter({ text: 'Utilisez /evenements configurer pour modifier les intervalles et le salon' })
            .setTimestamp(),
        ],
      });
    }

    // ── activer ────────────────────────────────────────────────────────────
    if (sub === 'activer') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      const eventId = interaction.options.getString('evenement');
      const events  = RandomEventService.getAllEvents();
      const ev      = events[eventId];

      await RandomEventService.enable(eventId, interaction.client);

      return interaction.editReply({
        embeds: [
          embedBuilder.success(
            `${ev.label} activé`,
            `L'événement sera déclenché automatiquement à intervalles aléatoires.\n\n` +
            `📝 Utilisez \`/evenements configurer\` pour ajuster l'intervalle et le salon.`
          ),
        ],
      });
    }

    // ── desactiver ─────────────────────────────────────────────────────────
    if (sub === 'desactiver') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      const eventId = interaction.options.getString('evenement');
      const events  = RandomEventService.getAllEvents();
      const ev      = events[eventId];

      await RandomEventService.disable(eventId);

      return interaction.editReply({
        embeds: [
          embedBuilder.success(
            `${ev.label} désactivé`,
            'L\'événement ne se déclenchera plus automatiquement.'
          ),
        ],
      });
    }

    // ── configurer ─────────────────────────────────────────────────────────
    if (sub === 'configurer') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

      const eventId  = interaction.options.getString('evenement');
      const salon    = interaction.options.getChannel('salon');
      const minH     = interaction.options.getInteger('intervalle_min');
      const maxH     = interaction.options.getInteger('intervalle_max');

      const events = RandomEventService.getAllEvents();
      const ev     = events[eventId];
      const cfg    = await EventConfig.findOne({ eventId });

      // Validation de l'intervalle
      const newMin = minH ?? cfg?.minIntervalH ?? ev.defaultMinH;
      const newMax = maxH ?? cfg?.maxIntervalH ?? ev.defaultMaxH;

      if (newMin >= newMax) {
        return interaction.editReply({
          embeds: [embedBuilder.error('Intervalle invalide', `L'intervalle minimum (${newMin}h) doit être inférieur au maximum (${newMax}h).`)],
        });
      }

      const changes = {};
      if (salon !== null && salon !== undefined) changes.channelId = salon.id;
      if (minH  !== null && minH  !== undefined) changes.minIntervalH = minH;
      if (maxH  !== null && maxH  !== undefined) changes.maxIntervalH = maxH;

      if (!Object.keys(changes).length) {
        return interaction.editReply({
          embeds: [embedBuilder.error('Aucun changement', 'Précise au moins un paramètre à modifier (salon, intervalle-min ou intervalle-max).')],
        });
      }

      await RandomEventService.updateConfig(eventId, changes);

      const updatedCfg = await EventConfig.findOne({ eventId });
      const salonLabel = updatedCfg.channelId ? `<#${updatedCfg.channelId}>` : '_(général par défaut)_';

      return interaction.editReply({
        embeds: [
          embedBuilder.success(
            `${ev.label} — Configuration mise à jour`,
            `📢 Salon : ${salonLabel}\n` +
            `⏱️ Intervalle : \`${updatedCfg.minIntervalH}h – ${updatedCfg.maxIntervalH}h\`\n\n` +
            (updatedCfg.enabled
              ? '✅ L\'événement a été replanifié avec les nouveaux paramètres.'
              : '⚠️ L\'événement est inactif. Active-le avec `/evenements activer`.')
          ),
        ],
      });
    }

    // ── forcer ─────────────────────────────────────────────────────────────
    if (sub === 'forcer') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

      const eventId   = interaction.options.getString('evenement');
      const salonOpt  = interaction.options.getChannel('salon');
      const events    = RandomEventService.getAllEvents();
      const ev        = events[eventId];

      const channelId = salonOpt?.id || null;
      const success   = await RandomEventService.forceNow(eventId, channelId);

      if (!success) {
        return interaction.editReply({
          embeds: [embedBuilder.error(
            'Salon introuvable',
            'Aucun salon n\'est configuré pour cet événement et le salon général est manquant.\n' +
            'Configure un salon avec `/evenements configurer`.'
          )],
        });
      }

      return interaction.editReply({
        embeds: [
          embedBuilder.success(
            `${ev.label} — Déclenché manuellement`,
            `L'événement a été lancé immédiatement${salonOpt ? ` dans <#${salonOpt.id}>` : ''} ! 🎲`
          ),
        ],
      });
    }
  },
};
