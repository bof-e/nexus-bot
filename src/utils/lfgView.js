const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const embedBuilder = require('./embedBuilder');

// Vue partagée des annonces LFG (utilisée par /lfg et l'outil createLFG)
function lfgEmbed(post) {
  const spots = post.slots - post.players.length;
  const players = post.players.map(id => `<@${id}>`).join(', ') || '_Aucun_';
  return embedBuilder.base(post.closed ? 0x95a5a6 : 0x2ecc71)
    .setTitle(`🎮 LFG — ${post.game}`)
    .setDescription(post.description || '_Pas de description_')
    .addFields(
      { name: '👥 Joueurs',      value: players,                           inline: false },
      { name: '🎯 Places',       value: `${spots} restante${spots>1?'s':''}`, inline: true },
      { name: '⏱ Expire',        value: `<t:${Math.floor(post.expiresAt/1000)}:R>`, inline: true },
      { name: '📌 Statut',       value: post.closed ? '🔒 Complet/Fermé' : '🟢 Ouvert',  inline: true },
    )
    .setFooter({ text: `ID : ${post._id}` });
}

function lfgRow(postId, closed) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`lfg_join_${postId}`)
      .setLabel('Rejoindre')
      .setStyle(ButtonStyle.Success)
      .setDisabled(closed),
    new ButtonBuilder()
      .setCustomId(`lfg_close_${postId}`)
      .setLabel('Fermer')
      .setStyle(ButtonStyle.Danger),
  );
}

module.exports = { lfgEmbed, lfgRow };
