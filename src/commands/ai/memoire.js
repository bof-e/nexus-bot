const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const MemoryItem = require('../../database/models/MemoryItem');
const MemoryService = require('../../services/MemoryService');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('memoire')
    .setDescription('Gérer ta mémoire : activer, voir, oublier tes faits mémorisés')
    .addSubcommand(sub =>
      sub.setName('activer').setDescription('Autorise Nexus à mémoriser durablement des faits sur toi')
    )
    .addSubcommand(sub =>
      sub.setName('desactiver').setDescription('Retire ton consentement (les faits existants restent)')
    )
    .addSubcommand(sub =>
      sub.setName('voir').setDescription('Liste les faits que Nexus retient sur toi')
    )
    .addSubcommand(sub =>
      sub.setName('oublier')
        .setDescription('Supprime un fait par son numéro (/memoire voir)')
        .addIntegerOption(o => o.setName('numero').setDescription('Numéro du fait').setRequired(true).setMinValue(1))
    )
    .addSubcommand(sub =>
      sub.setName('tout-oublier').setDescription('Efface TOUS tes faits mémorisés (avec confirmation)')
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    try {
      const discordId = interaction.user.id;

      if (sub === 'activer' || sub === 'desactiver') {
        const consent = sub === 'activer';
        const User = require('../../database/models/User');
        await User.updateOne(
          { discordId },
          { $set: { memoryConsent: consent, memoryAsked: true } },
          { upsert: true }
        );
        // Au retrait du consentement, les faits 'pending' (jamais vectorisés,
        // jamais envoyés) sont supprimés — les faits 'ready' restent consultables
        // mais ne seront plus enrichis.
        if (!consent) {
          await MemoryItem.deleteMany({ discordId, kind: 'user_fact', status: 'pending' }).catch(() => {});
        }
        return interaction.editReply({
          embeds: [embedBuilder.success('Mémoire', consent
            ? 'Mémoire **activée** : Nexus peut retenir des faits durables sur toi (jeux, main, rang, horaires). Tu peux tout effacer avec `/memoire tout-oublier`.'
            : 'Mémoire **désactivée** : Nexus n\'extraira plus de nouveaux faits. Les existants restent — utilise `/memoire tout-oublier` pour les purger.')],
        });
      }

      if (sub === 'voir') {
        const facts = await MemoryItem.find({ discordId, kind: 'user_fact' })
          .sort({ createdAt: -1 }).limit(50).select('text category createdAt').lean();
        if (!facts.length) {
          return interaction.editReply({ embeds: [embedBuilder.base(0x888780).setTitle('🧠 Ta mémoire').setDescription('Aucun fait mémorisé. Active-la avec `/memoire activer` et discute un peu.')] });
        }
        const lines = facts.map((f, i) => `**${i + 1}.** ${f.text} _(${f.category})_`);
        return interaction.editReply({
          embeds: [embedBuilder.base(0x9b59b6)
            .setTitle(`🧠 ${facts.length} fait(s) mémorisé(s)`)
            .setDescription(lines.join('\n').slice(0, 4000))
            .setFooter({ text: 'Oublie un fait avec /memoire oublier <numéro>' })],
        });
      }

      if (sub === 'oublier') {
        const n = interaction.options.getInteger('numero');
        const facts = await MemoryItem.find({ discordId, kind: 'user_fact' })
          .sort({ createdAt: -1 }).limit(50).select('_id text').lean();
        const target = facts[n - 1];
        if (!target) return interaction.editReply({ embeds: [embedBuilder.error('Mémoire', 'Numéro invalide. Vérifie avec `/memoire voir`.')] });
        await MemoryItem.deleteOne({ _id: target._id });
        return interaction.editReply({ embeds: [embedBuilder.success('Oublié', `Fait supprimé : « ${target.text} »`)] });
      }

      if (sub === 'tout-oublier') {
        // Confirmation par bouton
        const row = new (require('discord.js').ActionRowBuilder)().addComponents(
          new (require('discord.js').ButtonBuilder)().setCustomId(`memoire_wipe_${discordId}`).setLabel('Tout effacer').setStyle(require('discord.js').ButtonStyle.Danger),
          new (require('discord.js').ButtonBuilder)().setCustomId(`memoire_wipe_no_${discordId}`).setLabel('Annuler').setStyle(require('discord.js').ButtonStyle.Secondary),
        );
        return interaction.editReply({
          content: '⚠️ **Effacer toute ta mémoire ?** Cette action est irréversible.',
          components: [row],
        });
      }
    } catch (e) {
      logger.error(`[/memoire] ${e.message}`);
      return interaction.editReply({ embeds: [embedBuilder.error('Erreur', 'Une erreur est survenue.')] }).catch(() => {});
    }
  },

  // Gestion des boutons de confirmation /memoire
  // customId : memoire_wipe_<discordId> ou memoire_wipe_no_<discordId>
  async handleButton(interaction) {
    const parts = interaction.customId.split('_');
    const discordId = parts[parts.length - 1];
    const cancel = parts[2] === 'no';
    if (interaction.user.id !== discordId) {
      return interaction.reply({ content: 'Seul le demandeur peut confirmer.', flags: MessageFlags.Ephemeral });
    }
    try { await interaction.deferUpdate(); } catch {}
    if (!cancel) {
      await MemoryItem.deleteMany({ discordId, kind: 'user_fact' });
      return interaction.editReply({
        content: '🧠 Mémoire entièrement effacée.', components: [],
      }).catch(() => interaction.followUp({ content: '🧠 Mémoire entièrement effacée.', flags: MessageFlags.Ephemeral }));
    }
    return interaction.editReply({ content: 'Annulé.', components: [] }).catch(() => {});
  },
};
