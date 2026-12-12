/**
 * Action « lfgNudge » — propose de créer le LFG avec un bouton.
 * Le cliqueur devient propriétaire du LFG (LFGService.createPost).
 * Aucun ping de rôle ; les membres nommés l'ont été par le message.
 */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { postMessage } = require('./_post');
const embedBuilder = require('../../../utils/embedBuilder');
const voice = require('../voice');

module.exports = {
  id: 'lfgNudge',
  tier: 'social',
  cost: {},

  validate(params) {
    return !!params?.game && !!params?.channelId;
  },

  dryRun(params) {
    return { ok: true, preview: `LFG ${params.game}` };
  },

  async execute(params, ctx) {
    const { client, guild } = ctx;
    const channel = await client.channels.fetch(params.channelId).catch(() => null);
    if (!channel?.isTextBased()) return { skipped: true, reason: 'salon introuvable' };

    const embed = embedBuilder.base(0x5865F2)
      .setTitle('🎮 Convergence de joueurs')
      .setDescription(params.text || `${params.n || 3} joueurs sur **${params.game}** — quelqu'un lance l'annonce ?`)
      .setTimestamp();

    // Discord limite customId à 100 caractères : on borne à 68 octets UTF-8 avant base64url (≤ 92 car. + 5 = 97)
    let gameSlice = '';
    for (const ch of String(params.game)) {
      if (Buffer.byteLength(gameSlice + ch, 'utf8') > 68) break;
      gameSlice += ch;
    }
    const gameB64 = Buffer.from(gameSlice, 'utf8').toString('base64url');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`ilfg:${gameB64}`)
        .setLabel(`Créer le LFG ${String(params.game).slice(0, 30)}`)
        .setStyle(ButtonStyle.Success)
    );

    const named = params.namedUsers || [];
    const message = await channel.send({
      embeds: [embed], components: [row],
      allowedMentions: { users: named, parse: [] },
    });
    return { message, channelId: channel.id, namedUsers: named };
  },
};
