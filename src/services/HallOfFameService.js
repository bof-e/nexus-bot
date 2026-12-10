const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const MemoryService = require('./MemoryService');
const MemoryItem   = require('../database/models/MemoryItem');
const UserRepository = require('../database/UserRepository');
const embedBuilder = require('../utils/embedBuilder');
const logger       = require('../utils/logger');
const Features     = require('./ai/Features');

const THRESHOLD = 10; // réactions pour entrer au hall of fame

/** Déclenché par messageReactionAdd — copie le message si seuil atteint. */
async function handleReaction(reaction, user, client) {
  try {
    if (!(await Features.isEnabled('hall_of_fame'))) return;
    if (user.bot) return;
    const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
    if (!message || message.author?.bot || message.system) return;

    // Seuil : total des réactions du message
    const total = [...message.reactions.cache.values()].reduce((s, r) => s + r.count, 0);
    if (total < THRESHOLD) return;

    // Dédup : une seule entrée par message source (kind 'lore' actuel,
    // 'kb_chunk' pour les entrées créées avant le typage lore)
    const tag = `hof:${message.guildId}:${message.id}`;
    const exists = await MemoryItem.exists({
      guildId: message.guildId, source: tag, kind: { $in: ['lore', 'kb_chunk'] },
    }).catch(() => null);
    if (exists) return;

    const channelId = await UserRepository.getSetting('hall_of_fame_channel_id');
    const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
    if (!channel?.isTextBased()) {
      logger.debug('[HallOfFame] salon non configuré (hall_of_fame_channel_id)');
      return;
    }

    // Anecdote « lore » pour Nexus
    const loreText = await require('./ai/LLMService').generateOnce({
      purpose: 'lore',
      system: 'Tu es Nexus. Écris UNE phrase d\'anecdote hilarante sur ce message culte du serveur (2e degré, jamais moqueur envers une personne précise).',
      prompt: `<message auteur="${message.author.username}">\n${(message.cleanContent || message.content || '').slice(0, 500)}\n</message>`,
      allowFallback: false,
      allowFallback: true,
      tier: 'chat',
    }).catch(() => null);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`hof_del_${Buffer.from(`${message.guildId}:${message.id}`).toString('base64url')}`).setLabel('Retirer du hall').setStyle(ButtonStyle.Danger).setEmoji('🗑️'),
    );

    const sent = await channel.send({
      content: `🏆 **Message culte** — <@${message.author.id}> · [lien](${message.url})`,
      embeds: [embedBuilder.base(0xF1C40F)
        .setDescription(
          ((message.cleanContent || message.content || '').slice(0, 1000) || '*[embed/média]*') +
          (loreText ? `\n\n> *Nexus : ${loreText}*` : '')
        )
        .setFooter({ text: `${total} réactions` })],
      components: [row],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    if (!sent) return;

    // Enregistre le lore (anecdote générée, plus jetée) + la copie source
    await MemoryItem.create({
      guildId: message.guildId, kind: 'lore',
      category: 'autre',
      text: `Lore serveur : message culte de ${message.author.username} — "${(message.cleanContent || message.content || '').slice(0, 200)}"${loreText ? ` Anecdote : ${loreText}` : ''}`,
      source: tag, status: 'pending',
    }).catch(() => {});
    await UserRepository.setSetting(`hof_msg_${message.id}`, sent.id).catch(() => {});
    logger.info(`[HallOfFame] Message ${message.id} intégré (${total} réactions)`);
  } catch (e) {
    logger.warn(`[HallOfFame] ${e.message}`);
  }
}

/** Bouton « Retirer du hall » — auteur du message ou ManageMessages. */
async function handleRemove(interaction) {
  const [guildId, messageId] = Buffer.from(interaction.customId.replace('hof_del_', ''), 'base64url').toString().split(':');
  const sourceMsgId = await UserRepository.getSetting(`hof_msg_${messageId}`);
  const hallMsg = sourceMsgId ? await interaction.channel.messages.fetch(sourceMsgId).catch(() => null) : null;
  const source = await interaction.guild.channels.cache.get(interaction.channelId)
    ? await interaction.client.channels.fetch(interaction.channelId).then(c => c.messages.fetch(messageId).catch(() => null)).catch(() => null)
    : null;

  const isAuthor = source?.author?.id === interaction.user.id;
  const canMod = interaction.member?.permissions?.has(PermissionFlagsBits.ManageMessages);
  if (!isAuthor && !canMod) {
    return interaction.reply({ content: 'Seul l\'auteur du message original ou un modo peut le retirer.', flags: MessageFlags.Ephemeral });
  }
  if (hallMsg) await hallMsg.delete().catch(() => {});
  await MemoryItem.deleteMany({ guildId, source: `hof:${guildId}:${messageId}`, kind: { $in: ['lore', 'kb_chunk'] } }).catch(() => {});
  await interaction.reply({ content: 'Retiré du hall of fame.', flags: MessageFlags.Ephemeral });
}

module.exports = { handleReaction, handleRemove, THRESHOLD };
