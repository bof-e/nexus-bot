/**
 * Helper d'envoi pour les actions « sociales » du Gouverneur.
 * Embed sobre, mentions explicites, jamais de rôle/@here.
 */
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const embedBuilder = require('../../../utils/embedBuilder');
const logger = require('../../../utils/logger');

const COLORS = { fete: 0xF1C40F, hype: 0xE67E22, pique: 0xE74C3C, pince: 0x95A5A6, nostalgique: 0x9B59B6 };

/**
 * Poste le message d'une initiative.
 * @param {object} params { text, title?, channelId, namedUsers[], facts }
 * @param {object} ctx    { client, guild, occasion }
 * @returns {{ message, channelId, namedUsers }}
 */
async function postMessage(params, ctx) {
  const { client, guild } = ctx;
  const channel = await client.channels.fetch(params.channelId).catch(() => null);
  if (!channel?.isTextBased()) throw new Error(`Salon ${params.channelId} introuvable`);

  const register = params.facts?.register || 'pince';
  const embed = embedBuilder.base(COLORS[register] || 0x5865F2);
  if (params.title) embed.setTitle(params.title);
  embed.setDescription(params.text);
  embed.setTimestamp();

  const payload = { embeds: [embed] };

  // Bouton « ne plus me cibler » quand l'initiative nomme quelqu'un (phase 4)
  const named = params.namedUsers || [];
  if (named.length) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`initiative_optout:${named[0]}`)
        .setLabel('Ne plus me cibler')
        .setStyle(ButtonStyle.Secondary)
    );
    payload.components = [row];
  }

  const message = await channel.send({ ...payload, allowedMentions: { users: named, parse: [] } });
  logger.info(`[Initiative] envoyé type=${ctx.occasion?.type} canal=#${channel.name} msg=${message.id}`);
  return { message, channelId: channel.id, namedUsers: named };
}

module.exports = { postMessage, COLORS };
