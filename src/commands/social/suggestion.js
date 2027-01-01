const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const SuggestionRepository = require('../../database/SuggestionRepository');
const UserRepository       = require('../../database/UserRepository');
const ShadowBadgeService   = require('../../services/ShadowBadgeService');
const embedBuilder         = require('../../utils/embedBuilder');
const config               = require('../../../config');

// Suggestions distinctes downvoltées par utilisateur et par jour (badge shadow contrarian).
// Map<"userId:YYYY-MM-DD", Set<suggestionId>> — un même suggestion ne compte qu'une fois.
const _dailyDownvotes = new Map();

function _downvotedToday(userId, dayKey, suggestionId) {
  const key = `${userId}:${dayKey}`;
  let set = _dailyDownvotes.get(key);
  if (!set) {
    set = new Set();
    _dailyDownvotes.set(key, set);
    // Élagage : garder uniquement les clés du jour courant et de la veille
    for (const k of _dailyDownvotes.keys()) {
      if (!k.endsWith(dayKey) && !k.endsWith(_prevDayKey(dayKey))) _dailyDownvotes.delete(k);
    }
  }
  const isNew = !set.has(suggestionId);
  set.add(suggestionId);
  return set.size;
}

function _prevDayKey(dayKey) {
  const d = new Date(dayKey + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function suggEmbed(s) {
  const score = s.upvotes.length - s.downvotes.length;
  const statusColor = { pending: 0xF5A623, approved: 0x2ecc71, rejected: 0xe74c3c }[s.status];
  const statusLabel = { pending: '⏳ En attente', approved: '✅ Approuvée', rejected: '❌ Rejetée' }[s.status];
  return embedBuilder.base(statusColor)
    .setTitle('💡 Suggestion')
    .setDescription(s.content)
    .addFields(
      { name: 'Statut',   value: statusLabel, inline: true },
      { name: 'Score',    value: `👍 ${s.upvotes.length} · 👎 ${s.downvotes.length} · **${score > 0 ? '+' : ''}${score}**`, inline: true },
      { name: 'Auteur',   value: `<@${s.discordId}>`, inline: true },
      ...(s.adminNote ? [{ name: '📝 Note admin', value: s.adminNote }] : []),
    )
    .setFooter({ text: `ID : ${s._id}` })
    .setTimestamp(s.createdAt);
}

function suggRow(id, status) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sugg_up_${id}`).setLabel('👍').setStyle(ButtonStyle.Success).setDisabled(status !== 'pending'),
    new ButtonBuilder().setCustomId(`sugg_down_${id}`).setLabel('👎').setStyle(ButtonStyle.Danger).setDisabled(status !== 'pending'),
  );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Système de suggestions communautaires')
    .addSubcommand(s => s.setName('ajouter')
      .setDescription('Soumettre une suggestion')
      .addStringOption(o => o.setName('idee').setDescription('Ta suggestion').setRequired(true).setMaxLength(500))
    )
    .addSubcommand(s => s.setName('liste').setDescription('Voir les dernières suggestions'))
    .addSubcommand(s => s.setName('traiter')
      .setDescription('Approuver ou rejeter une suggestion (Admin)')
      .addStringOption(o => o.setName('id').setDescription('ID de la suggestion').setRequired(true))
      .addStringOption(o => o.setName('decision').setDescription('Décision').setRequired(true)
        .addChoices({ name: '✅ Approuver', value: 'approved' }, { name: '❌ Rejeter', value: 'rejected' }))
      .addStringOption(o => o.setName('note').setDescription('Note explicative').setRequired(false))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'ajouter') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      const content = interaction.options.getString('idee');
      const sugg    = await SuggestionRepository.create(interaction.user.id, content);

      // Poster dans le canal de suggestions si configuré
      const channelId = await UserRepository.getSetting('suggestions_channel') || config.channels.updates;
      let msg = null;
      if (channelId) {
        try {
          const ch = await interaction.client.channels.fetch(channelId).catch(() => null);
          if (ch?.isTextBased()) {
            msg = await ch.send({ embeds: [suggEmbed(sugg)], components: [suggRow(sugg._id.toString(), 'pending')] });
            await SuggestionRepository.setMessage(sugg._id, msg.id, channelId);
          }
        } catch {}
      }

      return interaction.editReply({ embeds: [embedBuilder.success('Suggestion envoyée !', 'Ta suggestion a été soumise à la communauté. Merci !')] });
    }

    if (sub === 'liste') {
      try { await interaction.deferReply(); } catch { return; }
      const suggestions = await SuggestionRepository.getRecent(8);
      if (!suggestions.length) {
        return interaction.editReply({ embeds: [embedBuilder.error('Aucune suggestion', 'Pas encore de suggestion. Sois le premier avec `/suggestion ajouter` !')] });
      }
      const lines = suggestions.map(s => {
        const score = s.upvotes.length - s.downvotes.length;
        const status = { pending: '⏳', approved: '✅', rejected: '❌' }[s.status];
        return `${status} **${s.content.slice(0, 60)}${s.content.length > 60 ? '…' : ''}**\n┗ <@${s.discordId}> · 👍${s.upvotes.length} 👎${s.downvotes.length} · score **${score > 0 ? '+' : ''}${score}**`;
      });
      return interaction.editReply({
        embeds: [embedBuilder.base(0xF5A623).setTitle('💡 Suggestions récentes').setDescription(lines.join('\n\n'))],
      });
    }

    if (sub === 'traiter') {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      // BUG FIX: has('ManageGuild') ne fonctionne pas — utiliser PermissionFlagsBits
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.editReply({ embeds: [embedBuilder.error('Permission refusée', 'Cette commande est réservée aux modérateurs.')] });
      }
      const id       = interaction.options.getString('id');
      const decision = interaction.options.getString('decision');
      const note     = interaction.options.getString('note') || '';

      const sugg = await SuggestionRepository.setStatus(id, decision, note);
      if (!sugg) return interaction.editReply({ embeds: [embedBuilder.error('Introuvable', 'Suggestion non trouvée.')] });

      // Mettre à jour le message original
      if (sugg.messageId && sugg.channelId) {
        try {
          const ch  = await interaction.client.channels.fetch(sugg.channelId).catch(() => null);
          const msg = await ch?.messages.fetch(sugg.messageId).catch(() => null);
          if (msg) await msg.edit({ embeds: [suggEmbed(sugg)], components: [suggRow(id, decision)] });
        } catch {}
      }

      return interaction.editReply({
        embeds: [embedBuilder.success('Traité', `Suggestion **${decision === 'approved' ? 'approuvée ✅' : 'rejetée ❌'}**`)],
      });
    }
  },

  async handleButton(interaction) {
    const [, action, id] = interaction.customId.split('_');
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    const sugg = await SuggestionRepository.vote(id, interaction.user.id, action === 'up' ? 'up' : 'down');
    if (!sugg) {
      const existing = await SuggestionRepository.getById(id).catch(() => null);
      if (!existing) return interaction.editReply({ embeds: [embedBuilder.error('Erreur', 'Suggestion introuvable.')] });
      if (existing.discordId === interaction.user.id) {
        return interaction.editReply({ embeds: [embedBuilder.error('Vote refusé', 'Tu ne peux pas voter pour ta propre suggestion.')] });
      }
      return interaction.editReply({ embeds: [embedBuilder.error('Vote fermé', 'Cette suggestion a déjà été traitée.')] });
    }

    // Shadow badge contrarian : suggestions distinctes downvoltées aujourd'hui
    if (action === 'down') {
      const today = new Date().toISOString().slice(0, 10);
      const count = _downvotedToday(interaction.user.id, today, id);
      await ShadowBadgeService.onSuggestionDownvote(interaction.user.id, count).catch(() => {});
    }

    // Màj embed
    try { await interaction.message.edit({ embeds: [suggEmbed(sugg)], components: [suggRow(id, sugg.status)] }); } catch {}

    return interaction.editReply({ content: action === 'up' ? '👍 Vote enregistré !' : '👎 Vote enregistré !', embeds: [] });
  },
};
