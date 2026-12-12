const LFGRepository = require('../database/LFGRepository');
const embedBuilder  = require('../utils/embedBuilder');
const { lfgEmbed, lfgRow } = require('../utils/lfgView');
const MemoryItem    = require('../database/models/MemoryItem');
const VoicePair     = require('../database/models/VoicePair');
const User          = require('../database/models/User');
const config        = require('../../config');

/**
 * Logique LFG partagée entre /lfg creer et l'outil IA createLFG.
 * createPost envoie le message et renvoie { post, message }.
 */
class LFGService {
  async createPost({ channel, discordId, game, description = '', slots = 4, durationH = 3 }) {
    const existing = await LFGRepository.getUserActive(discordId);
    if (existing) {
      return { error: 'existing', message: 'Ce membre a déjà un LFG ouvert.' };
    }
    const post = await LFGRepository.create(discordId, game, description, slots, durationH);
    try {
      require('./NexusBus').publish('lfg.created', {
        guildId: channel.guild?.id || null, actors: [discordId], channelId: channel.id,
        data: { game, slots },
      });
    } catch {}

    // Phase 4 : matchmaking — suggérer des coéquipiers compatibles (sans ping)
    let suggestions = '';
    try {
      const Features = require('./ai/Features');
      const UsageTracker = require('./ai/UsageTracker');
      if (await Features.isEnabled('matchmaking_lfg') && !(await UsageTracker.isOverBudget())) {
        suggestions = await this._suggestTeammates(channel.guild, game, discordId);
      }
    } catch {}

    const message = await channel.send({
      embeds: [lfgEmbed(post)],
      components: [lfgRow(post._id.toString(), false)],
      content: suggestions || undefined,
    });
    await LFGRepository.setMessage(post._id, message.id, channel.id);
    return { post, message };
  }

  /**
   * Suggestion de coéquipiers : même jeu (mémoire), souvent ensemble en vocal,
   * en ligne. Renvoie un texte SANS ping automatique.
   */
  async _suggestTeammates(guild, game, excludeId) {
    if (!guild || !game) return '';
    const names = new Map(); // discordId -> raison

    // 1. Faits mémoire : même jeu (uniquement membres ayant consenti à la mémoire)
    try {
      const facts = await MemoryItem.find({
        guildId: guild.id, kind: 'user_fact', discordId: { $ne: excludeId },
        category: 'jeu', status: 'ready',
        text: new RegExp(game.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      }).limit(20).select('discordId text').lean();
      const factIds = [...new Set(facts.map(f => f.discordId).filter(Boolean))];
      if (factIds.length) {
        const consented = await User.find({ discordId: { $in: factIds }, memoryConsent: true })
          .select('discordId').lean();
        const okSet = new Set(consented.map(u => u.discordId));
        for (const f of facts) {
          if (f.discordId && okSet.has(f.discordId)) names.set(f.discordId, `aussi sur ${game}`);
        }
      }
    } catch {}

    // 2. Duos vocaux fréquents (hors membres ayant désactivé le suivi vocal)
    try {
      const pairs = await VoicePair.find({ guildId: guild.id }).sort({ secondsTogether: -1 }).limit(50).lean();
      const candidateIds = [];
      for (const p of pairs) {
        const other = p.userA === excludeId ? p.userB : (p.userB === excludeId ? p.userA : null);
        if (other) candidateIds.push(other);
      }
      const optedOutUsers = candidateIds.length
        ? await User.find({ discordId: { $in: candidateIds }, voiceTrackingOptOut: true }).select('discordId').lean()
        : [];
      const blocked = new Set(optedOutUsers.map(u => u.discordId));
      for (const p of pairs) {
        if (names.size >= 3) break;
        const other = p.userA === excludeId ? p.userB : (p.userB === excludeId ? p.userA : null);
        if (other && !blocked.has(other) && !names.has(other)) {
          names.set(other, `${Math.round(p.secondsTogether / 3600)}h de vocal ensemble`);
        }
      }
    } catch {}

    // 3. Filtrer : en ligne et pas le créateur, max 3
    const picks = [];
    for (const [id, raison] of names) {
      if (picks.length >= 3) break;
      const m = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);
      if (!m || m.user.bot || id === excludeId) continue;
      if (m.presence && ['online', 'idle', 'dnd'].includes(m.presence.status)) {
        picks.push(`• **${m.displayName}** — ${raison}`);
      }
    }
    return picks.length ? `🎯 Coéquipiers possibles :\n${picks.join('\n')}` : '';
  }
}

module.exports = new LFGService();
