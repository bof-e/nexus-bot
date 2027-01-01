const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const MemoryItem = require('../../database/models/MemoryItem');
const MemoryService = require('../../services/MemoryService');
const embedBuilder = require('../../utils/embedBuilder');
const logger = require('../../utils/logger');

const MODAL_ID = 'kb_add_modal';

function chunkText(text, size = 800, overlap = 100) {
  const chunks = [];
  let i = 0;
  while (i < text.length) {
    chunks.push(text.slice(i, i + size));
    i += size - overlap;
    if (chunks.length > 50) break; // sécurité
  }
  return chunks.filter(c => c.trim().length > 20);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('kb')
    .setDescription('Base de connaissance du serveur (règles, FAQ) — searchable par Nexus')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub =>
      sub.setName('ajouter').setDescription('Ajoute du texte (modal) ou un fichier .txt/.md')
        .addStringOption(o => o.setName('fichier').setDescription('Chemin ou nom du fichier à ingérer').setRequired(false))
    )
    .addSubcommand(sub =>
      sub.setName('lister').setDescription('Liste les sources de la base de connaissance')
    )
    .addSubcommand(sub =>
      sub.setName('supprimer')
        .setDescription('Supprime tous les chunks d\'une source')
        .addStringOption(o => o.setName('source').setDescription('Source exacte (ex: kb:regles.md)').setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    try {
      if (sub === 'ajouter') {
        const fichier = interaction.options.getString('fichier');
        if (fichier) {
          const safeName = path.basename(fichier);
          if (safeName !== fichier || !/\.(txt|md)$/i.test(safeName)) {
            return interaction.reply({
              embeds: [embedBuilder.error('KB', 'Nom de fichier invalide : utilise uniquement un fichier `.txt` ou `.md` placé dans `data/kb/`.')],
              flags: MessageFlags.Ephemeral,
            });
          }
          const kbDir = path.resolve(__dirname, '../../../data/kb');
          const filePath = path.join(kbDir, safeName);
          if (!fs.existsSync(filePath)) {
            return interaction.reply({
              embeds: [embedBuilder.error('KB', `Fichier \`${safeName}\` introuvable dans \`data/kb/\`.`)],
              flags: MessageFlags.Ephemeral,
            });
          }
          const stat = fs.statSync(filePath);
          if (stat.size > 200_000) {
            return interaction.reply({
              embeds: [embedBuilder.error('KB', 'Fichier trop volumineux (max 200 Ko).')],
              flags: MessageFlags.Ephemeral,
            });
          }
          const content = fs.readFileSync(filePath, 'utf8').trim();
          const chunks = chunkText(content);
          if (!chunks.length) {
            return interaction.reply({
              embeds: [embedBuilder.error('KB', 'Le fichier est vide ou trop court.')],
              flags: MessageFlags.Ephemeral,
            });
          }
          const source = `kb:${safeName}`;
          const itemStatus = require('../../services/EmbeddingService').enabled() ? 'pending' : 'ready';
          await MemoryItem.deleteMany({ guildId: interaction.guildId, kind: 'kb_chunk', source });
          const docs = chunks.map(c => ({
            guildId: interaction.guildId, kind: 'kb_chunk', discordId: null,
            category: 'autre', text: c, source, status: itemStatus,
          }));
          await MemoryItem.insertMany(docs);
          return interaction.reply({
            embeds: [embedBuilder.success('KB', `${docs.length} extrait(s) importé(s) depuis \`${source}\`.`)],
            flags: MessageFlags.Ephemeral,
          });
        }
        const modal = new ModalBuilder().setCustomId('kb_add_modal').setTitle('Ajouter à la base de connaissance');
        modal.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('kb_text')
            .setLabel('Texte (règles, FAQ…)')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Colle ici les règles, la FAQ ou toute info que Nexus doit connaître…')
            .setRequired(true)
            .setMaxLength(4000)
        ));
        return interaction.showModal(modal);
      }

      if (sub === 'lister') {
        const sources = await MemoryItem.aggregate([
          { $match: { guildId: interaction.guildId, kind: 'kb_chunk' } },
          { $group: { _id: '$source', chunks: { $sum: 1 }, updatedAt: { $max: '$updatedAt' } } },
          { $sort: { updatedAt: -1 } },
        ]);
        if (!sources.length) return interaction.reply({ embeds: [embedBuilder.base(0x888780).setTitle('📚 Base de connaissance').setDescription('Vide. Ajoute du contenu avec `/kb ajouter`.')], flags: MessageFlags.Ephemeral });
        const lines = sources.map(s => `• \`${s._id}\` — ${s.chunks} extrait(s)`);
        return interaction.reply({
          embeds: [embedBuilder.base(0x9b59b6).setTitle('📚 Base de connaissance').setDescription(lines.join('\n').slice(0, 4000))],
          flags: MessageFlags.Ephemeral,
        });
      }

      if (sub === 'supprimer') {
        const source = interaction.options.getString('source');
        const res = await MemoryItem.deleteMany({ guildId: interaction.guildId, kind: 'kb_chunk', source });
        return interaction.reply({
          embeds: [embedBuilder.success('KB', `${res.deletedCount} extrait(s) supprimé(s) pour \`${source}\`.`)],
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (e) {
      logger.error(`[/kb] ${e.message}`);
      return interaction.reply({ embeds: [embedBuilder.error('Erreur', 'Une erreur est survenue.')] , flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  },

  // Modal de saisie du texte
  async handleModal(interaction) {
    if (interaction.customId !== 'kb_add_modal') return;
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const text = interaction.fields.getTextInputValue('kb_text').trim();
    const source = `kb:manuel_${Date.now()}`;
    const chunks = chunkText(text);
    const itemStatus = require('../../services/EmbeddingService').enabled() ? 'pending' : 'ready';
    const docs = chunks.map(c => ({
      guildId: interaction.guildId, kind: 'kb_chunk', discordId: null,
      category: 'autre', text: c, source, status: itemStatus,
    }));
    await MemoryItem.insertMany(docs);
    return interaction.editReply({
      embeds: [embedBuilder.success('KB', `${docs.length} extrait(s) ajouté(s) (source \`${source}\`). Vectorisation en cours — la recherche sera dispo dans ~5 min.`)],
    });
  },
};
