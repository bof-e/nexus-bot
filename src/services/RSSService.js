const dns = require('dns').promises;
const net = require('net');
const Parser = require('rss-parser');
const GameRepository = require('../database/GameRepository');
const RSSFeedRepository = require('../database/RSSFeedRepository');
const UserRepository = require('../database/UserRepository');
const embedBuilder = require('../utils/embedBuilder');
const config = require('../../config');
const logger = require('../utils/logger');

const parser = new Parser({
  timeout: 10000,
  headers: {
    'User-Agent': 'NexusBot/3.0 (+https://github.com/bof-e/nexus-bot)',
    'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  },
});

/** Vérifie si une IP (v4 ou v6) ou un hostname est privé/local/réservé (anti-SSRF). */
function isPrivateIP(ip) {
  const addr = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!addr) return true;
  if (addr.startsWith('::ffff:')) return isPrivateIP(addr.slice(7));
  if (addr === '::' || addr === '::1' || addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe80:')) return true;
  const ipv4 = addr.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a === 169 && b === 254) return true;           // link-local
    if (a === 172 && b >= 16 && b <= 31) return true;  // RFC1918
    if (a === 192 && b === 0) return true;             // IETF protocol assignments
    if (a === 192 && b === 168) return true;           // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true;                         // multicast / reserved
    return false;
  }
  return net.isIP(addr) === 6 ? false : true;
}

/** Bloque les hôtes locaux/privés (anti-SSRF synchrone). */
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) return isPrivateIP(h);
  return false;
}

/** Résout le DNS et vérifie qu'aucune IP retournée n'est privée/réservée. */
async function assertPublicHost(hostname) {
  if (isPrivateHost(hostname)) throw new Error('Hôte local ou privé interdit.');
  if (net.isIP(hostname)) return;
  const records = await dns.lookup(hostname, { all: true });
  if (!records?.length) throw new Error('Hôte introuvable.');
  for (const r of records) {
    if (isPrivateIP(r.address)) throw new Error('Résolution DNS vers une IP privée interdite.');
  }
}

/** Récupère et parse un flux RSS/Atom en validant DNS et redirections (anti-SSRF). */
async function fetchAndParseFeed(rawUrl, maxRedirects = 3) {
  let currentUrl = rawUrl;
  for (let i = 0; i <= maxRedirects; i++) {
    const parsed = new URL(currentUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Protocole non autorisé.');
    }
    await assertPublicHost(parsed.hostname);

    const res = await fetch(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'User-Agent': 'NexusBot/3.0 (+https://github.com/bof-e/nexus-bot)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`Redirection HTTP ${res.status} sans cible.`);
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    return parser.parseString(xml);
  }
  throw new Error('Trop de redirections.');
}

/**
 * Normalise une saisie utilisateur en URL RSS/Atom valide :
 * - `steam:230410` → flux officiel Steam News
 * - `https://store.steampowered.com/app/230410/...` → flux officiel Steam News
 * - URL http(s) publique → URL inchangée
 * Retourne `{ ok: true, url }` ou `{ ok: false, reason }`.
 */
function normalizeFeedUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) return { ok: false, reason: 'URL vide.' };

  const steamShortcut = raw.match(/^steam:(\d{2,10})$/i);
  if (steamShortcut) {
    return { ok: true, url: `https://store.steampowered.com/feeds/news/app/${steamShortcut[1]}/` };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: 'URL invalide (utilisez `https://...` ou `steam:<appId>`).' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, reason: 'Seuls les protocoles http et https sont autorisés.' };
  }
  if (isPrivateHost(parsed.hostname)) {
    return { ok: false, reason: 'Hôte local ou privé interdit.' };
  }

  // Conversion automatique d'une page magasin Steam en flux RSS
  if (parsed.hostname.endsWith('steampowered.com')) {
    const appMatch = parsed.pathname.match(/^\/app\/(\d{2,10})(?:\/|$)/i);
    if (appMatch) {
      return { ok: true, url: `https://store.steampowered.com/feeds/news/app/${appMatch[1]}/` };
    }
  }

  return { ok: true, url: parsed.toString() };
}

/** Retire les balises HTML et normalise les espaces pour un extrait lisible. */
function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extrait date fiable, clé unique et texte propre d'un item RSS/Atom. */
function extractItemMeta(item, now = Date.now()) {
  if (!item) return null;
  const rawDate = item.isoDate || item.pubDate || item.dcDate || null;
  const parsedTime = rawDate ? new Date(rawDate).getTime() : NaN;
  const updateTime = Number.isFinite(parsedTime) && parsedTime > 0 ? parsedTime : now;
  const itemKey = String(item.guid || item.id || item.link || item.title || '').slice(0, 500);
  const title = String(item.title || 'Nouvelle mise à jour').trim();
  const link = String(item.link || '').trim();
  const rawContent = item.contentSnippet || item.content || item.summary || '';
  const cleanText = stripHtml(rawContent);
  return { updateTime, itemKey, title, link, cleanText };
}

class RSSService {
  /** Seed initial depuis config.rssFeeds uniquement si RSSFeed est vide. */
  async ensureSeeded() {
    try {
      const count = await RSSFeedRepository.count();
      if (count > 0) return 0;
      const entries = Object.entries(config.rssFeeds || {});
      let inserted = 0;
      for (const [gameName, rawUrl] of entries) {
        const norm = normalizeFeedUrl(rawUrl);
        if (!norm.ok) continue;
        const legacyTime = await GameRepository.getRSSLastUpdate(gameName).catch(() => 0);
        const { feed } = await RSSFeedRepository.upsertFeed({
          gameName,
          url: norm.url,
          enabled: true,
        });
        if (legacyTime && !feed.lastUpdateTime) {
          await RSSFeedRepository.markSuccess(feed._id, { lastUpdateTime: legacyTime });
        }
        inserted++;
      }
      if (inserted) logger.info(`[RSS] ${inserted} flux par défaut initialisé(s) en base`);
      return inserted;
    } catch (e) {
      logger.warn(`[RSS] Seed impossible : ${e.message}`);
      return 0;
    }
  }

  /** Teste et parse un flux RSS/Atom sans modifier la base. */
  async validateFeed(rawUrl) {
    const norm = normalizeFeedUrl(rawUrl);
    if (!norm.ok) return { ok: false, reason: norm.reason };
    try {
      const feed = await fetchAndParseFeed(norm.url);
      const latest = feed?.items?.[0] ? extractItemMeta(feed.items[0]) : null;
      return {
        ok: true,
        url: norm.url,
        feedTitle: feed?.title || '',
        itemCount: feed?.items?.length || 0,
        latest,
      };
    } catch (e) {
      return { ok: false, reason: `Flux inaccessible ou invalide (${e.message})` };
    }
  }

  /** Résout le salon Discord cible (salon du flux > update_channel_id > config.channels.updates). */
  async resolveChannel(client, feedChannelId = null) {
    const settingChannel = await UserRepository.getSettingCached('update_channel_id').catch(() => null);
    const channelId = feedChannelId || settingChannel || config.channels.updates;
    if (!channelId) return null;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    return channel?.isTextBased() ? channel : null;
  }

  async checkAll(client, onlyGame = null) {
    await this.ensureSeeded();

    let feeds;
    if (onlyGame) {
      const single = await RSSFeedRepository.findByGame(onlyGame);
      feeds = single ? [single] : [];
    } else {
      feeds = await RSSFeedRepository.findEnabled();
    }
    if (!feeds.length) return { checked: 0, published: 0, errors: 0 };

    const results = await Promise.allSettled(
      feeds.map(feed => this._checkFeed(client, feed))
    );

    let published = 0;
    let errors = 0;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        if (r.value?.published) published++;
        if (r.value?.error) errors++;
      } else {
        errors++;
      }
    }
    return { checked: feeds.length, published, errors };
  }

  async _checkFeed(client, feed) {
    const game = feed.gameName;
    try {
      const parsed = await fetchAndParseFeed(feed.url);
      const latestItem = parsed?.items?.[0];
      if (!latestItem) {
        await RSSFeedRepository.markSuccess(feed._id, {});
        return { published: false };
      }

      const meta = extractItemMeta(latestItem);
      const sameKey = meta.itemKey && feed.lastItemKey && meta.itemKey === feed.lastItemKey;
      const isNewer = !feed.lastUpdateTime || meta.updateTime > feed.lastUpdateTime;

      if (sameKey || !isNewer) {
        await RSSFeedRepository.markSuccess(feed._id, {});
        return { published: false };
      }

      const channel = await this.resolveChannel(client, feed.channelId);
      if (!channel) {
        logger.warn(`[RSS] Aucun salon valide pour "${game}" (configurez /config salon ou /rss salon)`);
        await RSSFeedRepository.markFailure(feed._id, 'Salon de publication non configuré ou introuvable');
        return { published: false, error: true };
      }

      // Résumé IA optionnel (et réutilisé pour l'indexation KB)
      const aiSummary = await this._summarizeForAnnouncement(game, meta).catch(() => null);
      const fallbackExcerpt = meta.cleanText
        ? meta.cleanText.slice(0, 350) + (meta.cleanText.length > 350 ? '…' : '')
        : '';

      const embed = embedBuilder.gameUpdate(
        game,
        meta.title,
        meta.link,
        aiSummary || fallbackExcerpt
      );
      await channel.send({ embeds: [embed] });

      await RSSFeedRepository.markSuccess(feed._id, {
        lastUpdateTime: meta.updateTime,
        lastItemKey: meta.itemKey,
        lastTitle: meta.title,
      });
      // Synchronisation RSSUpdate pour le détecteur d'initiatives patchDrop
      await GameRepository.setRSSLastUpdate(game, meta.updateTime).catch(() => {});
      logger.info(`[RSS] Mise à jour envoyée pour ${game} : ${meta.title}`);

      // Indexation KB (réutilise aiSummary pour éviter un 2e appel LLM)
      this._indexPatchNote(game, meta, channel.guildId, aiSummary).catch(e =>
        logger.warn(`[RSS] Indexation KB ${game} : ${e.message}`)
      );

      return { published: true };
    } catch (error) {
      logger.warn(`[RSS] Erreur pour ${game} : ${error.message}`);
      await RSSFeedRepository.markFailure(feed._id, error.message).catch(() => {});
      return { published: false, error: true };
    }
  }

  /**
   * Génère un résumé court en français (3-4 points) via LLMService
   * si `rss_ia` est activé et le budget quotidien n'est pas dépassé.
   */
  async _summarizeForAnnouncement(game, meta, { force = false } = {}) {
    const LLMService = require('./ai/LLMService');
    if (!LLMService.enabled) return null;

    const Features = require('./ai/Features');
    if (!force && !(await Features.isEnabled('rss_ia').catch(() => false))) return null;

    const UsageTracker = require('./ai/UsageTracker');
    if (await UsageTracker.isOverBudget().catch(() => true)) return null;

    const body = meta.cleanText || meta.title || '';
    if (body.length < 40) return null;

    const text = await LLMService.generateOnce({
      purpose: 'recap',
      system:
        'Tu es Nexus, assistant gaming. Résume cette annonce/patch note en français en 3-4 points courts et concrets (nouveautés, équilibrages, dates ou récompenses). Pas d\'introduction ni de blabla, max 700 caractères.',
      prompt: `Jeu : ${game}\nTitre : ${meta.title}\nContenu :\n${body.slice(0, 6000)}`,
      allowFallback: true,
      tier: 'chat',
    });
    return text ? text.slice(0, 750) : null;
  }

  /**
   * Résume la dernière actualité d'un jeu à la demande (/rss resumer).
   */
  async summarizeLatest(gameName) {
    await this.ensureSeeded();
    const feed = await RSSFeedRepository.findByGame(gameName);
    if (!feed) return { ok: false, reason: `Aucun flux trouvé pour **${gameName}**.` };

    let parsed;
    try {
      parsed = await fetchAndParseFeed(feed.url);
    } catch (e) {
      return { ok: false, reason: `Impossible de lire le flux de **${feed.gameName}** (${e.message}).` };
    }

    const latestItem = parsed?.items?.[0];
    if (!latestItem) return { ok: false, reason: `Aucun article trouvé dans le flux de **${feed.gameName}**.` };

    const meta = extractItemMeta(latestItem);
    const aiSummary = await this._summarizeForAnnouncement(feed.gameName, meta, { force: true }).catch(() => null);
    const excerpt = aiSummary || meta.cleanText.slice(0, 600) || '_Aucun contenu détaillé disponible._';
    return {
      ok: true,
      gameName: feed.gameName,
      meta,
      summary: excerpt,
      usedAI: Boolean(aiSummary),
    };
  }

  /**
   * Indexe le patch note comme kb_chunk (jusqu'à 800 car., TTL 90 j).
   */
  async _indexPatchNote(game, meta, guildId, precomputedSummary = null) {
    const MemoryService = require('./MemoryService');
    if (!MemoryService.memoryEnabled()) return;

    const raw = meta.cleanText || meta.title || '';
    if (!raw || raw.length < 40) return;

    let summary = precomputedSummary;
    if (!summary) {
      const UsageTracker = require('./ai/UsageTracker');
      const LLMService = require('./ai/LLMService');
      if (LLMService.enabled && !(await UsageTracker.isOverBudget().catch(() => true))) {
        summary = await LLMService.generateOnce({
          purpose: 'recap',
          system: 'Résume ce patch note de jeu vidéo en 3-4 phrases factuelles (français) : nouveautés, équilibrages, dates importantes. Pas de commentaire.',
          prompt: `Jeu : ${game}\nTitre : ${meta.title}\nContenu :\n${raw.slice(0, 8000)}`,
          allowFallback: false,
          tier: 'smart',
        }).catch(() => null);
      }
    }

    const text = (summary ? `${meta.title} — ${summary}` : `${meta.title} — ${raw}`).slice(0, 800);
    const EmbeddingService = require('./EmbeddingService');
    const MemoryItem = require('../database/models/MemoryItem');
    const targetGuild = guildId || config.guildId || 'global';
    await MemoryItem.create({
      guildId: targetGuild,
      kind: 'kb_chunk',
      discordId: null,
      category: 'autre',
      text,
      source: `rss:${game}`,
      status: EmbeddingService.enabled() ? 'pending' : 'ready',
      expiresAt: new Date(Date.now() + 90 * 86_400_000),
    });
    try {
      require('./NexusBus').publish('patch.indexed', {
        guildId: targetGuild,
        data: { game, title: meta.title || '' },
      });
    } catch {}
    logger.info(`[RSS] Patch note indexé dans la KB : ${game}`);
  }
}

const instance = new RSSService();
instance.normalizeFeedUrl = normalizeFeedUrl;
instance.stripHtml = stripHtml;
instance.extractItemMeta = extractItemMeta;
instance.isPrivateHost = isPrivateHost;
module.exports = instance;
