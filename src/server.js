const express = require('express');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { ChannelType } = require('discord.js');
const UserRepository = require('./database/UserRepository');
const GameRepository = require('./database/GameRepository');
const User = require('./database/models/User');
const { levelFromXP, rankName } = require('./utils/levelCalc');
const config = require('../config');
const crypto = require('crypto');
const logger = require('./utils/logger');

function startServer(client) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  const adminOk = (req) => {
    const expected = process.env.ADMIN_API_KEY || config.adminApiKey;
    const received = String(req.headers['authorization'] || '');
    if (!expected || received.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
  };

  // Rate limiting simple en mémoire (60 req/min par IP) sur les routes sensibles
  const _rateHits = new Map();
  let _lastRateCleanup = 0;
  const rateLimit = (req, res, next) => {
    const now = Date.now();
    if (now - _lastRateCleanup > 5 * 60_000) {
      _lastRateCleanup = now;
      for (const [ip, e] of _rateHits) if (now > e.resetAt) _rateHits.delete(ip);
    }
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = _rateHits.get(ip);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + 60_000 };
      _rateHits.set(ip, entry);
    }
    entry.count++;
    if (entry.count > 60) return res.status(429).json({ error: 'Trop de requêtes' });
    next();
  };

  // Cache 60 s pour /leaderboard
  let _leaderboardCache = { html: null, at: 0 };

  app.get('/', (req, res) => {
    res.status(200).send('Nexus Bot is alive!');
  });

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      botReady: client.isReady(),
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Page dashboard HTML (les données restent derrière /api/dashboard + ADMIN_API_KEY)
  app.get('/dashboard', (req, res) => {
    res.sendFile(require('path').join(__dirname, 'server', 'dashboard.html'));
  });

  // Leaderboard : données communautaires réservées aux administrateurs, avec cache 60 s et rate-limit.
  app.get('/leaderboard', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).send('Unauthorized');
    if (_leaderboardCache.html && Date.now() - _leaderboardCache.at < 60_000) {
      return res.send(_leaderboardCache.html);
    }
    try {
      const topUsers = await UserRepository.topByXP(15);
      const entries = topUsers.map(u => ({
        username: u.username,
        xp: u.xp,
        level: levelFromXP(u.xp),
        rank: rankName(levelFromXP(u.xp)),
      }));

      // Statistiques globales
      const stats = await User.aggregate([
        {
          $group: {
            _id: null,
            totalXP: { $sum: '$xp' },
            totalCoins: { $sum: { $ifNull: ['$coins', 0] } },
            count: { $sum: 1 }
          }
        }
      ]);
      const global = stats[0] || { totalXP: 0, totalCoins: 0, count: 0 };

      const rows = entries.map((e, i) =>
        `<tr class="${i < 3 ? `rank-${i + 1}` : ''}">
          <td>${i + 1}</td>
          <td>${escHtml(e.username)}</td>
          <td>${e.level}</td>
          <td>${e.xp.toLocaleString()}</td>
          <td>${escHtml(e.rank)}</td>
        </tr>`
      ).join('');

      const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Nexus — Leaderboard</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #1a1a2e; color: #e0e0e0; margin: 0; padding: 2rem; }
    h1 { color: #7F77DD; }
    .stats-container { display: flex; gap: 20px; margin-bottom: 2rem; flex-wrap: wrap; }
    .stat-card { background: #252545; padding: 15px 25px; border-radius: 8px; border-left: 4px solid #7F77DD; min-width: 150px; }
    .stat-value { font-size: 1.5rem; font-weight: bold; color: #fff; display: block; }
    .stat-label { font-size: 0.85rem; color: #aaa; text-transform: uppercase; }
    table { width: 100%; border-collapse: collapse; max-width: 800px; }
    th { background: #534AB7; color: white; padding: 12px; text-align: left; }
    td { padding: 12px; border-bottom: 1px solid #333; }
    tr:hover td { background: #2a2a3e; }
    .rank-1 td:first-child { color: #EF9F27; font-weight: bold; }
    .rank-2 td:first-child { color: #B4B2A9; font-weight: bold; }
    .rank-3 td:first-child { color: #D85A30; font-weight: bold; }
    footer { margin-top: 2rem; color: #666; font-size: 0.8rem; }
  </style>
</head>
<body>
  <h1>🏆 Nexus — Leaderboard</h1>

  <div class="stats-container">
    <div class="stat-card">
      <span class="stat-label">Membres</span>
      <span class="stat-value">${global.count.toLocaleString()}</span>
    </div>
    <div class="stat-card">
      <span class="stat-label">XP Total</span>
      <span class="stat-value">${global.totalXP.toLocaleString()}</span>
    </div>
    <div class="stat-card">
      <span class="stat-label">Coins en circulation</span>
      <span class="stat-value">${global.totalCoins.toLocaleString()} 🪙</span>
    </div>
  </div>

  <table>
    <thead><tr><th>#</th><th>Joueur</th><th>Niveau</th><th>XP</th><th>Rang</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <footer>Mis à jour en temps réel · Nexus Bot v3.0</footer>
</body>
</html>`;
      _leaderboardCache = { html, at: Date.now() };
      res.send(html);
    } catch (err) {
      logger.error(`[Server] Erreur leaderboard : ${err.message}`);
      res.status(500).send('Erreur interne du serveur');
    }
  });

  // Endpoint JSON Leaderboard (top XP + top Coins) pour le dashboard
  app.get('/api/leaderboard', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const limit = Math.min(25, Math.max(3, parseInt(req.query.limit, 10) || 15));
      const [topXP, topCoins, agg] = await Promise.all([
        UserRepository.topByXP(limit),
        User.find({}).sort({ coins: -1 }).limit(limit).select('discordId username xp coins').lean(),
        User.aggregate([
          { $group: { _id: null, totalXP: { $sum: '$xp' }, totalCoins: { $sum: { $ifNull: ['$coins', 0] } }, count: { $sum: 1 } } },
        ]),
      ]);
      const global = agg[0] || { totalXP: 0, totalCoins: 0, count: 0 };
      const mapUser = (u) => {
        const level = levelFromXP(u.xp || 0);
        return {
          discordId: u.discordId,
          username: u.username || 'Inconnu',
          xp: u.xp || 0,
          coins: u.coins || 0,
          level,
          rank: rankName(level),
        };
      };
      res.json({
        membersCount: global.count,
        totalXP: global.totalXP,
        totalCoins: global.totalCoins,
        byXP: topXP.map(mapUser),
        byCoins: topCoins.map(mapUser),
      });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Dashboard santé communauté : JSON des 7/30/90 derniers jours + période précédente
  app.get('/api/dashboard', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const DailyStats = require('./database/models/DailyStats');
      const days = [7, 30, 90].includes(parseInt(req.query.days, 10)) ? parseInt(req.query.days, 10) : 30;
      const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
      const prevSince = new Date(Date.now() - days * 2 * 86400_000).toISOString().slice(0, 10);
      const guildId = req.query.guildId ? String(req.query.guildId) : client.guilds.cache.first()?.id;
      const filter = guildId ? { guildId, date: { $gte: since } } : { date: { $gte: since } };
      const prevFilter = guildId
        ? { guildId, date: { $gte: prevSince, $lt: since } }
        : { date: { $gte: prevSince, $lt: since } };
      const [rows, prevRows] = await Promise.all([
        DailyStats.find(filter).sort({ date: -1 }).lean(),
        DailyStats.find(prevFilter).lean(),
      ]);
      const sumRows = (list) => list.reduce((a, r) => ({
        activeMembers: a.activeMembers + r.activeMembers,
        newMembers: a.newMembers + r.newMembers,
        voiceMinutes: a.voiceMinutes + r.voiceMinutes,
        aiRequests: a.aiRequests + r.aiRequests,
        aiCostUsd: a.aiCostUsd + r.aiCostUsd,
        sanctions: a.sanctions + r.sanctions,
      }), { activeMembers: 0, newMembers: 0, voiceMinutes: 0, aiRequests: 0, aiCostUsd: 0, sanctions: 0 });
      res.json({
        days: rows.length,
        windowDays: days,
        totals: sumRows(rows),
        previousTotals: prevRows.length ? sumRows(prevRows) : null,
        daily: rows,
      });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // API Admin pour voir les réglages
  app.get('/api/settings', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const Setting = require('./database/models/Setting');
      const all = await Setting.find({});
      res.json(all);
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Fonctionnalités IA : libellés + état courant (pour la page /dashboard)
  app.get('/api/features', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const Features = require('./services/ai/Features');
      res.json({ features: Features.FEATURES, enabled: await Features.status() });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Mise à jour d'un Setting — whitelist : features IA + réglages initiatives
  app.put('/api/settings/:key', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    const key = String(req.params.key || '');
    if (!/^(ai_feature_[a-z_]+|initiative_(mode|detectors|channels))$/.test(key)) {
      return res.status(403).json({ error: 'Clé non modifiable via le dashboard' });
    }
    try {
      const value = String(req.body?.value ?? '');
      if (key === 'initiative_mode' && !['off', 'shadow', 'live'].includes(value)) {
        return res.status(400).json({ error: 'mode invalide (off|shadow|live)' });
      }
      const Setting = require('./database/models/Setting');
      await Setting.findOneAndUpdate({ key }, { value }, { upsert: true });
      // Invalide le cache 30 s du mode gouverneur pour application immédiate
      try { require('./services/initiative/InitiativeGovernor')._modeCache = { at: 0, value: 'off' }; } catch {}
      res.json({ ok: true, key, value });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Journal des initiatives : compteurs, types, poids adaptatifs, réglages
  app.get('/api/initiatives', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const InitiativeLog = require('./database/models/InitiativeLog');
      const InitiativeStat = require('./database/models/InitiativeStat');
      const Governor = require('./services/initiative/InitiativeGovernor');
      const UserRepository = require('./database/UserRepository');

      const days = [7, 30, 90].includes(parseInt(req.query.days, 10)) ? parseInt(req.query.days, 10) : 7;
      const since = Date.now() - days * 86400_000;
      const sinceDate = new Date(since);
      const logs = await InitiativeLog.find({
        $or: [
          { sentAt: { $gte: since } },
          { scheduledFor: { $gte: since } },
          { createdAt: { $gte: sinceDate } },
        ],
      }).sort({ createdAt: -1 }).limit(500).lean();

      const byStatus = {}, byType = {};
      let scoreSum = 0, scoreN = 0;
      for (const l of logs) {
        byStatus[l.status] = (byStatus[l.status] || 0) + 1;
        byType[l.type] = (byType[l.type] || 0) + 1;
        if (l.status === 'sent' && l.score) { scoreSum += l.score; scoreN++; }
      }

      const recent = logs.slice(0, 40).map(l => ({
        type: l.type, status: l.status, score: l.score,
        text: ((l.facts && l.facts._text) || '').slice(0, 160) || l.silenceReason || '',
        outcome: l.outcome?.score ?? null,
        at: l.sentAt || l.scheduledFor || +new Date(l.createdAt),
        action: l.action, named: (l.namedUsers || []).length,
      }));

      const stats = await InitiativeStat.find({ key: /^type:/ }).lean();
      const [detRaw, chRaw] = await Promise.all([
        UserRepository.getSetting('initiative_detectors').catch(() => ''),
        UserRepository.getSetting('initiative_channels').catch(() => ''),
      ]);
      const guild = client.guilds.cache.first();
      const channels = guild
        ? [...guild.channels.cache.values()]
            .filter(c => c.isTextBased() && !c.isThread())
            .map(c => ({ id: c.id, name: c.name }))
        : [];

      res.json({
        days, mode: await Governor.mode(),
        byStatus, byType,
        avgScore: scoreN ? +(scoreSum / scoreN).toFixed(3) : null,
        recent, stats,
        detectors: [...Governor.detectors.keys()],
        actions: [...Governor.actions.keys()],
        selectedDetectors: detRaw ? detRaw.split(',').filter(Boolean) : [],
        channels,
        selectedChannels: chRaw ? chRaw.split(',').filter(Boolean) : [],
      });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Stats temps réel du serveur : voix live, événements actifs, giveaways, tickets…
  app.get('/api/server', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const User         = require('./database/models/User');
      const Clan         = require('./database/models/Clan');
      const Giveaway     = require('./database/models/Giveaway');
      const Ticket       = require('./database/models/Ticket');
      const ActiveEvent  = require('./database/models/ActiveEvent');
      const VoiceTerritory = require('./database/models/VoiceTerritory');
      const DailyStats   = require('./database/models/DailyStats');

      const now = Date.now();
      const todayKey = require('./utils/dateTime').portoNovoDateKey();
      const guildId = req.query.guildId ? String(req.query.guildId) : null;

      const [userCount, coinsAgg, clanCount, openTickets, activeGiveaways,
             territories, activeEvents, todayRows] = await Promise.all([
        User.countDocuments(),
        User.aggregate([{ $group: { _id: null, total: { $sum: { $ifNull: ['$coins', 0] } } } }]),
        Clan.countDocuments(),
        Ticket.countDocuments(guildId ? { guildId, status: 'open' } : { status: 'open' }),
        Giveaway.find({ ended: false, endsAt: { $gt: now } }).sort({ endsAt: 1 }).limit(20).lean(),
        VoiceTerritory.countDocuments(guildId ? { guildId } : {}),
        ActiveEvent.find({ ...(guildId ? { guildId } : {}), endsAt: { $gt: new Date() } }).sort({ endsAt: 1 }).lean(),
        DailyStats.find(guildId ? { guildId, date: todayKey } : { date: todayKey }).lean(),
      ]);

      // Vocaux en direct via le cache Discord (pas de requête API)
      const guilds = [...client.guilds.cache.values()].map(g => ({
        id: g.id, name: g.name, members: g.memberCount ?? g.members.cache.size,
      }));
      const voiceChannels = [];
      let voiceNow = 0;
      for (const g of client.guilds.cache.values()) {
        if (guildId && g.id !== guildId) continue;
        for (const c of g.channels.cache.values()) {
          if (c.type === ChannelType.GuildVoice && c.members.size > 0) {
            voiceNow += c.members.size;
            voiceChannels.push({ guild: g.name, id: c.id, name: c.name, count: c.members.size });
          }
        }
      }
      voiceChannels.sort((a, b) => b.count - a.count);

      res.json({
        guilds,
        users: userCount,
        totalCoins: coinsAgg[0]?.total ?? 0,
        clans: clanCount,
        territories,
        openTickets,
        voiceNow,
        voiceChannels: voiceChannels.slice(0, 15),
        activeEvents: activeEvents.map(e => {
          const st = e.state || {};
          const participants = Array.isArray(st.participants) ? st.participants.length
            : st.attackers ? Object.keys(st.attackers).length : null;
          return {
            eventId: e.eventId, channelId: e.channelId,
            endsAt: e.endsAt, remainingMs: Math.max(0, +new Date(e.endsAt) - now),
            participants,
          };
        }),
        giveaways: activeGiveaways.map(g => ({
          prize: g.prize, endsAt: g.endsAt, remainingMs: Math.max(0, g.endsAt - now),
          participants: (g.participants || []).length, winnerCount: g.winnerCount,
        })),
        today: {
          date: todayKey,
          activeMembers: todayRows.reduce((a, r) => a + r.activeMembers, 0),
          newMembers: todayRows.reduce((a, r) => a + r.newMembers, 0),
          voiceMinutes: todayRows.reduce((a, r) => a + r.voiceMinutes, 0),
          aiRequests: todayRows.reduce((a, r) => a + r.aiRequests, 0),
          aiCostUsd: todayRows.reduce((a, r) => a + r.aiCostUsd, 0),
          sanctions: todayRows.reduce((a, r) => a + r.sanctions, 0),
        },
      });
    } catch (err) {
      logger.error(`[Server] API error : ${err.message}`);
      res.status(500).json({ error: 'Erreur interne' });
    }
  });

  // Export complet de la base (admin) : toutes les collections MongoDB en un seul fichier JSON, streamé sans tout charger en mémoire.
  let _lastExportAt = 0;
  let _exportRunning = false;
  app.get('/api/export', rateLimit, async (req, res) => {
    if (!adminOk(req)) return res.status(401).json({ error: 'Unauthorized' });
    if (_exportRunning) {
      return res.status(429).json({ error: 'Un export est déjà en cours' });
    }
    if (Date.now() - _lastExportAt < 30_000) {
      return res.status(429).json({ error: 'Export déjà lancé récemment — réessaie dans quelques secondes' });
    }
    const mongoose = require('mongoose');
    const db = mongoose.connection.db;
    if (!db) return res.status(503).json({ error: 'Base de données non connectée' });

    _exportRunning = true;
    _lastExportAt = Date.now();
    try {
      let collections;
      try {
        collections = (await db.listCollections().toArray())
          .map(c => c.name)
          .filter(name => !name.startsWith('system.'))
          .sort();
      } catch (err) {
        logger.error(`[Server] Export error : ${err.message}`);
        return res.status(500).json({ error: 'Erreur interne' });
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="nexus-export-${stamp}.json"`);
      res.setHeader('Cache-Control', 'no-store');

      try {
        // pipeline gère le backpressure, la fermeture du curseur et les déconnexions client.
        await pipeline(Readable.from(exportDatabaseStream(db, collections)), res);
      } catch (err) {
        logger.error(`[Server] Export error : ${err.message}`);
        if (!res.headersSent) {
          res.removeHeader('Content-Type');
          res.removeHeader('Content-Disposition');
          res.removeHeader('Cache-Control');
          return res.status(500).json({ error: 'Erreur interne' });
        }
        if (!res.destroyed) res.destroy();
      }
    } finally {
      _exportRunning = false;
    }
  });

  const port = config.port;
  return app.listen(port, () => {
    logger.info(`[Server] Express démarré sur le port ${port}`);
  }).on('error', (err) => {
    logger.error(`[Server] Erreur démarrage : ${err.message}`);
  });
}

async function* exportDatabaseStream(db, collections) {
  yield `{"exportedAt":${JSON.stringify(new Date().toISOString())},"database":${JSON.stringify(db.databaseName)},"collections":{`;
  let firstColl = true;
  for (const name of collections) {
    if (!firstColl) yield ',';
    firstColl = false;
    yield `${JSON.stringify(name)}:[`;
    let firstDoc = true;
    const cursor = db.collection(name).find({});
    try {
      for await (const doc of cursor) {
        if (!firstDoc) yield ',';
        firstDoc = false;
        yield JSON.stringify(doc);
      }
    } finally {
      if (typeof cursor.close === 'function') {
        try { await cursor.close(); } catch {}
      }
    }
    yield ']';
  }
  yield '}}';
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { startServer };
