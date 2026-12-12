const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const MemoryItem     = require('../database/models/MemoryItem');
const Setting        = require('../database/models/Setting');
const User           = require('../database/models/User');
const UserRepository = require('../database/UserRepository');
const embedBuilder   = require('../utils/embedBuilder');
const logger         = require('../utils/logger');
const Features       = require('./ai/Features');

const THRESHOLD = 10; // réactions pour entrer au hall of fame
const _processing = new Set(); // verrou anti-double-publication pendant la latence LLM

/** Déclenché par messageReactionAdd — copie le message si seuil atteint. */
async function handleReaction(reaction, user, client) {
  let lockTag = null;
  try {
    if (!(await Features.isEnabled('hall_of_fame'))) return;
    if (user.bot) return;
    const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
    if (!message || !message.guildId || message.author?.bot || message.system) return;

    // Seuil : total des réactions du message
    const total = [...message.reactions.cache.values()].reduce((s, r) => s + r.count, 0);
    if (total < THRESHOLD) return;

    const tag = `hof:${message.guildId}:${message.id}`;
    if (_processing.has(tag)) return;
    _processing.add(tag);
    lockTag = tag;

    // Dédup atomique avant tout appel LLM : si un setting hof_msg_<id> existe déjà, on sort.
    const existingLock = await Setting.findOne({ key: `hof_msg_${message.id}` }).lean().catch(() => null);
    if (existingLock) return;
    const existsLore = await MemoryItem.exists({
      guildId: message.guildId, source: tag, kind: { $in: ['lore', 'kb_chunk'] },
    }).catch(() => null);
    if (existsLore) return;

    const channelId = await UserRepository.getSetting('hall_of_fame_channel_id');
    const channel = channelId ? await client.channels.fetch(channelId).catch(() => null) : null;
    if (!channel?.isTextBased()) {
      logger.debug('[HallOfFame] salon non configuré (hall_of_fame_channel_id)');
      return;
    }

    // Réservation atomique du verrou en base avant l'appel LLM
    try {
      await Setting.create({ key: `hof_msg_${message.id}`, value: `pending:${message.channelId}` });
    } catch {
      return; // déjà réservé par une autre réaction concurrente
    }

    // Anecdote « lore » pour Nexus (jamais de fallback hors DeepSeek)
    const loreText = await require('./ai/LLMService').generateOnce({
      purpose: 'lore',
      system: 'Tu es Nexus. Écris UNE phrase d\'anecdote hilarante sur ce message culte du serveur (2e degré, jamais moqueur envers une personne précise).',
      prompt: `<message auteur="${message.author.username}">\n${(message.cleanContent || message.content || '').slice(0, 500)}\n</message>`,
      allowFallback: false,
      tier: 'chat',
    }).catch(() => null);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`hof_del_${Buffer.from(`${message.guildId}:${message.channelId}:${message.id}`).toString('base64url')}`)
        .setLabel('Retirer du hall')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🗑️'),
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

    if (!sent) {
      await Setting.deleteOne({ key: `hof_msg_${message.id}` }).catch(() => {});
      return;
    }

    await UserRepository.setSetting(`hof_msg_${message.id}`, `${sent.id}:${message.channelId}`).catch(() => {});

    // Consentement mémoire requis pour copier le message dans le Lore durable
    const authorDoc = await User.findOne({ discordId: message.author.id }).select('memoryConsent').lean().catch(() => null);
    if (authorDoc?.memoryConsent) {
      await MemoryItem.create({
        guildId: message.guildId, kind: 'lore',
        category: 'autre',
        text: `Lore serveur : message culte de ${message.author.username} — "${(message.cleanContent || message.content || '').slice(0, 200)}"${loreText ? ` Anecdote : ${loreText}` : ''}`,
        source: tag, status: 'ready',
      }).catch(() => {});
    }
    logger.info(`[HallOfFame] Message ${message.id} intégré (${total} réactions)`);
  } catch (e) {
    logger.warn(`[HallOfFame] ${e.message}`);
  } finally {
    if (lockTag) _processing.delete(lockTag);
  }
}

/** Bouton « Retirer du hall » — auteur du message original ou ManageMessages. */
async function handleRemove(interaction) {
  const parts = Buffer.from(interaction.customId.replace('hof_del_', ''), 'base64url').toString().split(':');
  // Compatibilité ancien format (guildId:messageId) et nouveau format (guildId:sourceChannelId:messageId)
  const guildId = parts[0];
  const sourceChannelId = parts.length === 3 ? parts[1] : null;
  const messageId = parts.length === 3 ? parts[2] : parts[1];

  const saved = await UserRepository.getSetting(`hof_msg_${messageId}`);
  const [hallMsgId, savedChannelId] = String(saved || '').split(':');
  const resolvedSourceChannelId = sourceChannelId || savedChannelId || null;

  const hallMsg = hallMsgId && !hallMsgId.startsWith('pending')
    ? await interaction.channel.messages.fetch(hallMsgId).catch(() => null)
    : interaction.message;

  let source = null;
  if (resolvedSourceChannelId) {
    const srcChan = await interaction.client.channels.fetch(resolvedSourceChannelId).catch(() => null);
    if (srcChan?.isTextBased()) {
      source = await srcChan.messages.fetch(messageId).catch(() => null);
    }
  }
  // Repli via la mention <@authorId> du message du Hall si le message source a été supprimé
  const mentionedAuthorId = hallMsg?.content?.match(/<@!?(\d+)>/)?.[1] || null;
  const isAuthor = source?.author?.id === interaction.user.id || mentionedAuthorId === interaction.user.id;
  const canMod = interaction.member?.permissions?.has(PermissionFlagsBits.ManageMessages);

  if (!isAuthor && !canMod) {
    return interaction.reply({ content: 'Seul l\'auteur du message original ou un modo peut le retirer.', flags: MessageFlags.Ephemeral });
  }
  if (hallMsg) await hallMsg.delete().catch(() => {});
  await MemoryItem.deleteMany({ guildId, source: `hof:${guildId}:${messageId}`, kind: { $in: ['lore', 'kb_chunk'] } }).catch(() => {});
  await Setting.deleteOne({ key: `hof_msg_${messageId}` }).catch(() => {});
  await interaction.reply({ content: 'Retiré du hall of fame.', flags: MessageFlags.Ephemeral });
}

module.exports = { handleReaction, handleRemove, THRESHOLD };
