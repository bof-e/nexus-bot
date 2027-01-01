const XPService  = require('../services/XPService');
const LLMService = require('../services/ai/LLMService');
const AgentService = require('../services/ai/AgentService');
const RateLimiter  = require('../services/ai/RateLimiter');
const { sendSafeReply } = require('../utils/messageSplit');
const config     = require('../../config');
const logger             = require('../utils/logger');
const ShadowBadgeService    = require('../services/ShadowBadgeService');
const MemoryService         = require('../services/MemoryService');
const EmojiStockRepository  = require('../database/EmojiStockRepository');
const LogService            = require('../services/LogService');
const UserRepository        = require('../database/UserRepository');

// Anti-spam en mémoire + cooldown bourse par utilisateur/emoji
const _msgHistory = new Map(); // userId -> { lastMsgs: [ts], warned: bool }
const _emojiCooldowns = new Map(); // `${userId}:${emojiId}` -> ts
const EMOJI_IMPACT_CD = 60_000;
const EMOJI_MAX_PER_MSG = 3;
let _lastCleanupAt = 0;

function _cleanupMessageMaps(now) {
  if (now - _lastCleanupAt < 10 * 60_000) return;
  _lastCleanupAt = now;
  for (const [uid, data] of _msgHistory) {
    if (!data.lastMsgs.length || now - data.lastMsgs[data.lastMsgs.length - 1] > 60_000) {
      _msgHistory.delete(uid);
    }
  }
  for (const [k, ts] of _emojiCooldowns) {
    if (now - ts > EMOJI_IMPACT_CD * 2) _emojiCooldowns.delete(k);
  }
}

// Nettoie le texte : retire les mentions, les balises de réponse Discord, les espaces superflus.
function cleanContent(message, clientId) {
  const displayName = message.guild?.members?.me?.displayName || 'Nexus';
  const escapedDisplayName = displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return message.content
    .replace(new RegExp(`<@!?${clientId}>`, 'g'), '')
    .trim()
    || message.cleanContent.replace(new RegExp(`@${escapedDisplayName}`, 'gi'), '').trim();
}

// Détermine si le message s'adresse au bot.
function shouldRespond(message, client) {
  const { author, mentions, reference, channel } = message;

  // 1. Mention directe
  if (mentions.users.has(client.user.id)) return true;

  // 2. Salon IA dédié — testé AVANT la réponse à un message, sinon une réponse
  //    à un autre membre dans le salon IA ne déclencherait jamais le bot.
  const aiChannel = config.channels.ai;
  if (aiChannel && channel.id === aiChannel) return true;

  // 3. Réponse à un message du bot
  if (reference?.messageId) {
    // Cache d'abord ; l'API n'est interrogée que si le message n'y est pas.
    const replied = channel.messages?.cache?.get(reference.messageId);
    if (replied) return replied.author?.id === client.user.id;
    return 'FETCH_NEEDED';
  }

  return false;
}

module.exports = {
  name: 'messageCreate',
  async execute(message, client) {
    if (message.author.bot || !message.guild) return;

    const now = Date.now();
    _cleanupMessageMaps(now);

    // ── AUTO-MOD ──────────────────────────────────────────────────────
    const automodEnabled = (await UserRepository.getSettingCached('automod_enabled')) !== '0';
    if (automodEnabled && !message.member?.permissions.has('ManageMessages')) {
      // 1. Liens — whitelist stricte par nom d'hôte (phase 4), puis modération IA
      //    assistée si la fonction est activée (/config ia mod_lien).
      const LinkModerator = require('../services/ai/LinkModerator');
      const links = LinkModerator.extractLinks(message.content);
      if (links.length) {
        const suspicious = links.filter(l => !LinkModerator.whitelisted(l));
        if (suspicious.length > 0) {
          const verdict = await LinkModerator.moderateMessage(message).catch(() => 'delete');
          if (verdict === 'delete') {
            await message.delete().catch(() => {});
            await LogService.logAutoMod(message.guild, message.author, 'Lien suspect / Publicité', message.content);
            return message.channel.send(`⚠️ <@${message.author.id}>, les liens externes non autorisés sont interdits.`)
              .then(m => setTimeout(() => m.delete().catch(() => {}), 5000))
              .catch(() => {});
          }
          if (verdict === 'deleted') {
            return;
          }
          // 'flag' : le message reste, un signalement part aux mods
          // 'ok' : faux positif IA, on laisse passer
        }
      }

      // 2. Anti-Spam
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
          return message.channel.send(`⚠️ <@${message.author.id}>, calme-toi sur le spam !`)
            .then(m => setTimeout(() => m.delete().catch(() => {}), 5000))
            .catch(() => {});
        }
        return;
      }
      userData.warned = false;
      _msgHistory.set(message.author.id, userData);
    }

    // ── Tracking emojis pour la Bourse (plafonné par message et par minute) ──
    const emojiMatches = message.content.matchAll(/<a?:([\w]+):(\d+)>/g);
    const countedEmojiIds = new Set();
    for (const m of emojiMatches) {
      if (countedEmojiIds.size >= EMOJI_MAX_PER_MSG) break;
      if (countedEmojiIds.has(m[2]) || !message.guild.emojis.cache.has(m[2])) continue;
      const cdKey = `${message.author.id}:${m[2]}`;
      if (now - (_emojiCooldowns.get(cdKey) || 0) < EMOJI_IMPACT_CD) continue;
      _emojiCooldowns.set(cdKey, now);
      countedEmojiIds.add(m[2]);
      EmojiStockRepository.recordUsage(m[2], m[1]).catch(err => logger.error(`[Bourse] Erreur recordUsage : ${err.message}`));
    }

    // ── XP sur message (inchangé) ─────────────────────────────────────
    try {
      // Les missions comptent chaque message humain, indépendamment du cooldown XP.
      await XPService.progressMission(message.author.id, message.author.username, 'message', 1, message.guild);
      const xpRes = await XPService.tryAddMessageXP(message.author.id, message.author.username, message.guild);
      message._xpPrevMessageAt = xpRes?.prevMessageAt || null;
    } catch (e) {
      logger.debug(`[Message] XP erreur : ${e.message}`);
    }

    // Capteur de rythme (O(1), mémoire) — tout message humain du serveur
    try { require('../services/PulseService').recordMessage(message.guildId, message.channelId, message.author.id); } catch {}
    try {
      require('../services/NexusBus').publish('message.activity', {
        guildId: message.guildId, channelId: message.channelId, actors: [message.author.id],
      });
    } catch {}

    // ── Réponse IA ───────────────────────────────────────────────────
    if (!LLMService.enabled) return;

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

    // Rate-limit par membre + une seule génération par salon
    const rl = RateLimiter.check(message.author.id);
    if (!rl.ok) {
      if (rl.reason === 'daily_limit' && !rl.notified) {
        RateLimiter.markDailyNotified(message.author.id);
        await sendSafeReply(message, RateLimiter.dailyLimitMessage()).catch(() => {});
      }
      return;
    }
    // Calculé avant le verrou : une erreur de nettoyage ne peut plus laisser
    // le salon verrouillé indéfiniment.
    const userText = cleanContent(message, client.user.id);
    if (!RateLimiter.acquire(message.author.id, message.channel.id)) return;

    // Shadow badge : fantôme (retour après absence)
    await ShadowBadgeService.onReturnAfterSilence(message.author.id, message._xpPrevMessageAt).catch(() => {});
    ShadowBadgeService.updateLastSeen(message.author.id);

    // Vision : images jointes (max 4, 5 Mo, png/jpg/webp) — phase 4,
    // activable via /config ia vision. Un message sans texte est accepté s'il porte des images.
    const imageAttachments = (message.attachments?.size
      ? [...message.attachments.values()].filter(a =>
          a.contentType?.startsWith('image/') && ['image/png','image/jpeg','image/jpg','image/webp'].includes(a.contentType) && a.size <= 5 * 1024 * 1024
        ).slice(0, 4)
      : []);
    const visionEnabled = imageAttachments.length > 0
      && await require('../services/ai/Features').isEnabled('vision').catch(() => false);

    if ((!userText || userText.length < 1) && !visionEnabled) {
      RateLimiter.release(message.channel.id, message.author.id);
      return;
    }

    // Indicateur de frappe pendant la génération (toutes les 8 s)
    const typing = setInterval(() => {
      message.channel.sendTyping().catch(() => {});
    }, 8000);
    message.channel.sendTyping().catch(() => {});

    try {
      // Contexte enrichi : jeu actuel de l'utilisateur si dispo
      const presence = message.member?.presence;
      const game     = presence?.activities?.find(a => a.type === 0)?.name || null;

      // Vision : décrire les images puis laisser l'agent répondre avec ce contexte
      let effectiveText = userText;
      if (visionEnabled) {
        const UsageTracker = require('../services/ai/UsageTracker');
        const overBudget = await UsageTracker.isOverBudget().catch(() => false);
        const desc = overBudget ? null : await LLMService.describeImage({
          prompt: userText || 'Décris cette image de façon factuelle et concise (jeu, build, erreur, écran…).',
          imageUrls: imageAttachments.map(a => a.url),
          allowFallback: false,
        });
        if (desc) {
          effectiveText = `[L'utilisateur a joint ${imageAttachments.length} image(s) — description : ${desc}]\n${userText || 'Qu\'en penses-tu ?'}`;
        }
      }

      const { text: reply, sendConfirmations } = await AgentService.respond({
        channelId: message.channel.id,
        userText: effectiveText || userText,
        context: {
          username:   message.author.username,
          serverName: message.guild.name,
          game,
        },
        discordId: message.author.id,
        author:    message.author.username,
        ctx: {
          guild:   message.guild,
          channel: message.channel,
          member:  message.member,
          user:    message.author,
        },
        deferConfirmation: true,
      });

      if (reply) await ShadowBadgeService.onAIInteraction(message.author.id).catch(() => {});
      if (!reply) return;

      await sendSafeReply(message, reply)
        .catch(err => logger.warn(`[AI] Envoi impossible : ${err.message}`));
      await sendConfirmations().catch(() => {});

      // Proposition unique de consentement mémoire (phase 3). Ne jamais la
      // proposer si cette fonctionnalité est désactivée pour ce bot.
      if (MemoryService.memoryEnabled()) {
        try {
          const User = require('../database/models/User');
          const u = await User.findOne({ discordId: message.author.id }).select('memoryAsked memoryConsent').lean();
          if (u && !u.memoryAsked && !u.memoryConsent) {
            await User.updateOne({ discordId: message.author.id }, { $set: { memoryAsked: true } });
            await message.channel.send(
              `🧠 Tu veux que je me souvienne de toi ? Active la mémoire avec \`/memoire activer\` — tu pourras tout effacer à tout moment.`
            ).catch(() => {});
          }
        } catch {}
      }
    } catch (err) {
      logger.error(`[AI] Génération échouée : ${err.message}`);
      if (err?.kind === 'budget') {
        await sendSafeReply(message, 'Mon budget IA du jour est atteint. Reviens demain — même sarcasme, facture plus légère.')
          .catch(() => {});
      } else if (LLMService.isHardDown(err)) {
        await sendSafeReply(message, 'Mon cerveau est hors ligne, un admin a été prévenu.')
          .catch(() => {});
      } else {
        await sendSafeReply(message, 'Je lag un peu sur cette requête — réessaie dans quelques secondes.')
          .catch(() => {});
      }
    } finally {
      clearInterval(typing);
      RateLimiter.release(message.channel.id, message.author.id);
    }
  },
};
