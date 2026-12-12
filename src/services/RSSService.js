const Parser = require('rss-parser');
const GameRepository = require('../database/GameRepository');
const embedBuilder = require('../utils/embedBuilder');
const config = require('../../config');
const logger = require('../utils/logger');

const parser = new Parser({ timeout: 10000 });

class RSSService {
  async checkAll(client) {
    const channelId = config.channels.updates;
    if (!channelId) return;

    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) {
      logger.warn('[RSS] Canal UPDATE_CHANNEL_ID introuvable ou non textuel');
      return;
    }

    await Promise.allSettled(
      Object.entries(config.rssFeeds).map(([game, url]) =>
        this._checkFeed(channel, game, url)
      )
    );
  }

  async _checkFeed(channel, game, url) {
    try {
      const feed = await parser.parseURL(url);
      const latest = feed.items[0];
      if (!latest) return;

      const updateTime = new Date(latest.pubDate).getTime();
      const lastTime = await GameRepository.getRSSLastUpdate(game);

      if (!lastTime || updateTime > lastTime) {
        const embed = embedBuilder.gameUpdate(game, latest.title, latest.link);
        await channel.send({ embeds: [embed] });
        await GameRepository.setRSSLastUpdate(game, updateTime);
        logger.info(`[RSS] Mise à jour envoyée pour ${game}`);

        // Phase 3 : patch note → kb_chunk (résumé DeepSeek, TTL 90 j)
        this._indexPatchNote(game, latest, channel.guildId).catch(e =>
          logger.warn(`[RSS] Indexation KB ${game} : ${e.message}`));
      }
    } catch (error) {
      logger.warn(`[RSS] Erreur pour ${game}: ${error.message}`);
    }
  }

  /**
   * Résume un patch note et l'indexe comme kb_chunk (kind='kb_chunk',
   * source 'rss:<jeu>', expiresAt 90 jours). Un SEUL chunk par patch.
   */
  async _indexPatchNote(game, item, guildId) {
    const MemoryService = require('./MemoryService');
    if (!MemoryService.memoryEnabled()) return;

    const raw = item.contentSnippet || item.content || item.summary || item.title || '';
    if (!raw || raw.length < 50) return;

    const summary = await require('./ai/LLMService').generateOnce({
      purpose: 'recap',
      system: 'Résume ce patch note de jeu vidéo en 3-4 phrases factuelles (français) : nouveautés, équilibrages, dates importantes. Pas de commentaire.',
      prompt: `Jeu : ${game}\nTitre : ${item.title}\nContenu :\n${raw.slice(0, 8000)}`,
      allowFallback: false,
      tier: 'smart',
    });
    const text = (summary || `${item.title} — ${raw.slice(0, 200)}`).slice(0, 300);

    const MemoryItem = require('../database/models/MemoryItem');
    const targetGuild = guildId || config.guildId || 'global';
    await MemoryItem.create({
      guildId: targetGuild,
      kind: 'kb_chunk',
      discordId: null,
      category: 'autre',
      text,
      source: `rss:${game}`,
      status: 'pending',
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    });
    try {
      require('./NexusBus').publish('patch.indexed', {
        guildId: targetGuild,
        data: { game, title: item.title || '' },
      });
    } catch {}
    logger.info(`[RSS] Patch note indexé dans la KB : ${game}`);
  }
}

module.exports = new RSSService();
