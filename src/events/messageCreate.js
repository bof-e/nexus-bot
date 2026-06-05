const XPService  = require('../services/XPService');
const AIService  = require('../services/AIService');
const config     = require('../../config');
const logger             = require('../utils/logger');
const ShadowBadgeService    = require('../services/ShadowBadgeService');
const EmojiStockRepository  = require('../database/EmojiStockRepository');
const LogService            = require('../services/LogService');
const UserRepository        = require('../database/UserRepository');

// Anti-spam en mémoire
const _msgHistory = new Map(); // userId -> { lastMsgs: [ts], warned: bool }

// Nettoie le texte : retire les mentions, les balises de réponse Discord, les espaces superflus.
function cleanContent(message, clientId) {
  return message.content
    .replace(new RegExp(`<@!?${clientId}>`, 'g'), '')
    .trim()
    || message.cleanContent.replace(new RegExp(`@${message.guild?.members?.me?.displayName || 'Nexus'}`, 'gi'), '').trim();
}

// Détermine si le message s'adresse au bot.
function shouldRespond(message, client) {
  const { author, mentions, reference, channel } = message;

  // 1. Mention directe
  if (mentions.users.has(client.user.id)) return true;

  // 2. Réponse à un message du bot
  if (reference?.messageId) {
    // On récupère depuis le cache — si absent on ne bloque pas
    const replied = channel.messages?.cache?.get(reference.messageId);
    if (replied?.author?.id === client.user.id) return true;
    // Sans cache, on vérifie via l'API
    // (géré en async dans execute pour éviter de bloquer)
    return 'FETCH_NEEDED';
  }

  // 3. Salon IA dédié
  const aiChannel = config.channels.ai;
  if (aiChannel && channel.id === aiChannel) return true;

  return false;
}

module.exports = {
  name: 'messageCreate',
  async execute(message, client) {
    if (message.author.bot || !message.guild) return;

    // ── AUTO-MOD ──────────────────────────────────────────────────────
    const automodEnabled = (await UserRepository.getSetting('automod_enabled')) !== '0';
    if (automodEnabled && !message.member?.permissions.has('ManageMessages')) {
      // 1. Anti-liens malveillants / pub non autorisée
      const linkRegex = /(https?:\/\/[^\s]+)/gi;
      const links = message.content.match(linkRegex);
      if (links) {
        const whitelist = ['discord.gg/', 'discord.com/', 'tenor.com/', 'giphy.com/', 'youtube.com/', 'youtu.be/', 'twitch.tv/'];
        const suspicious = links.filter(l => !whitelist.some(w => l.includes(w)));

        if (suspicious.length > 0) {
          await message.delete().catch(() => {});
          await LogService.logAutoMod(message.guild, message.author, 'Lien suspect / Publicité', message.content);
          return message.channel.send(`⚠️ <@${message.author.id}>, les liens externes non autorisés sont interdits.`).then(m => setTimeout(() => m.delete().catch(() => {}), 5000));
        }
      }

      // 2. Anti-Spam
      const now = Date.now();
      const userData = _msgHistory.get(message.author.id) || { lastMsgs: [], warned: false };
      userData.lastMsgs.push(now);
      // Garder uniquement les 5 derniers messages des 10 dernières secondes
      userData.lastMsgs = userData.lastMsgs.filter(ts => now - ts < 10000);

      if (userData.lastMsgs.length > 5) {
        await message.delete().catch(() => {});
        if (!userData.warned) {
          userData.warned = true;
          _msgHistory.set(message.author.id, userData);
          await LogService.logAutoMod(message.guild, message.author, 'Spam (vitesse)', message.content);
          return message.channel.send(`⚠️ <@${message.author.id}>, calme-toi sur le spam !`).then(m => setTimeout(() => m.delete().catch(() => {}), 5000));
        }
        return;
      }
      userData.warned = false;
      _msgHistory.set(message.author.id, userData);
    }

    // ── Tracking emojis pour la Bourse ───────────────────────────────
    const emojiMatches = message.content.matchAll(/<a?:([\w]+):(\d+)>/g);
    for (const m of emojiMatches) {
      EmojiStockRepository.recordUsage(m[2], m[1]).catch(err => logger.error(`[Bourse] Erreur recordUsage : ${err.message}`));

    }

    // ── XP sur message (inchangé) ─────────────────────────────────────
    try {
      await XPService.tryAddMessageXP(message.author.id, message.author.username);
    } catch (e) {
      logger.debug(`[Message] XP erreur : ${e.message}`);
    }

    // ── Réponse IA ───────────────────────────────────────────────────
    if (!AIService.enabled) return;

    let trigger = shouldRespond(message, client);

    // Cas où il faut vérifier le message référencé via l'API
    if (trigger === 'FETCH_NEEDED') {
      try {
        const replied = await message.channel.messages.fetch(message.reference.messageId);
        trigger = replied?.author?.id === client.user.id;
      } catch {
        trigger = false;
      }
    }

    if (!trigger) return;

    // Rate-limit par canal
    if (!AIService.canRespond(message.channel.id)) return;

    // Shadow badge : fantôme (retour après absence)
    await ShadowBadgeService.onReturnAfterSilence(message.author.id).catch(() => {});
    ShadowBadgeService.updateLastSeen(message.author.id);

    const userText = cleanContent(message, client.user.id);
    if (!userText || userText.length < 1) return;

    // Indicateur de frappe pendant la génération
    await message.channel.sendTyping().catch(() => {});

    // Contexte enrichi : jeu actuel de l'utilisateur si dispo
    const presence = message.member?.presence;
    const game     = presence?.activities?.find(a => a.type === 0)?.name || null;

    const context = {
      username:   message.author.username,
      serverName: message.guild.name,
      game,
    };

    const reply = await AIService.respond(message.channel.id, userText, context, message.author.id);
    if (reply) await ShadowBadgeService.onAIInteraction(message.author.id).catch(() => {});
    if (!reply) return;

    // Répondre en thread du message original pour garder la lisibilité
    await message.reply({ content: reply, allowedMentions: { repliedUser: false } })
      .catch(err => logger.warn(`[AI] Envoi impossible : ${err.message}`));
  },
};
