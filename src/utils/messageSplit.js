/**
 * Découpage sûr des réponses longues pour Discord (limite 2 000 caractères)
 * sans couper un bloc de code, puis envoi avec protections anti-ping/anti-embed.
 */
const { MessageFlags } = require('discord.js');

function splitDiscordMessage(text, maxLen = 1950) {
  if (!text || text.length <= maxLen) return [text];
  const chunks = [];
  let rest = text;
  let openFence = '';

  while (rest.length + (openFence ? openFence.length + 1 : 0) > maxLen) {
    const budget = maxLen - (openFence ? openFence.length + 5 : 4);
    let cut = rest.lastIndexOf('\n', budget);
    if (cut < budget * 0.4) cut = rest.lastIndexOf(' ', budget);
    if (cut <= 0) cut = budget;

    let part = (openFence ? openFence + '\n' : '') + rest.slice(0, cut);
    const fenceMatches = part.match(/```[\w-]*/g) || [];
    if (fenceMatches.length % 2 !== 0) {
      openFence = fenceMatches[fenceMatches.length - 1];
      part += '\n```';
    } else {
      openFence = '';
    }
    chunks.push(part.trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push((openFence ? openFence + '\n' + rest : rest).trim());
  return chunks;
}

/**
 * Envoie une réponse IA : pas de ping (@everyone, users), pas d'aperçu de lien,
 * pas de notification de l'auteur cité.
 * target = Message (reply sur le premier chunk, send ensuite) ou TextChannel.
 */
async function sendSafeReply(target, text) {
  const parts = splitDiscordMessage(text);
  for (let i = 0; i < parts.length; i++) {
    const payload = {
      content: parts[i],
      flags: MessageFlags.SuppressEmbeds,
      allowedMentions: { parse: [], repliedUser: false },
    };
    await (i === 0 && target.reply ? target.reply(payload) : target.channel.send(payload));
  }
}

module.exports = { splitDiscordMessage, sendSafeReply };
