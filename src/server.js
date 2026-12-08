const express = require('express');
const UserRepository = require('./database/UserRepository');
const GameRepository = require('./database/GameRepository');
const User = require('./database/models/User');
const { levelFromXP, rankName } = require('./utils/levelCalc');
const config = require('../config');
const logger = require('./utils/logger');

function startServer(client) {
  const app = express();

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

  // Dashboard public (leaderboard read-only)
  app.get('/leaderboard', async (req, res) => {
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

      res.send(`<!DOCTYPE html>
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
  <footer>Mis à jour en temps réel · Nexus Bot v2</footer>
</body>
</html>`);
    } catch (err) {
      logger.error(`[Server] Erreur leaderboard : ${err.message}`);
      res.status(500).send('Erreur interne du serveur');
    }
  });

  // Dashboard santé communauté : JSON des 30 derniers jours (ADMIN_API_KEY requis)
  app.get('/api/dashboard', async (req, res) => {
    const auth = req.headers['authorization'];
    const expected = process.env.ADMIN_API_KEY || config.adminApiKey;
    if (!expected || auth !== expected) return res.status(401).json({ error: 'Unauthorized' });
    try {
      const DailyStats = require('./database/models/DailyStats');
      const days = [7, 30].includes(parseInt(req.query.days, 10)) ? parseInt(req.query.days, 10) : 30;
      const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
      const rows = await DailyStats.find({ date: { $gte: since } }).sort({ date: -1 }).lean();
      const totals = rows.reduce((a, r) => ({
        activeMembers: a.activeMembers + r.activeMembers,
        newMembers: a.newMembers + r.newMembers,
        voiceMinutes: a.voiceMinutes + r.voiceMinutes,
        aiRequests: a.aiRequests + r.aiRequests,
        aiCostUsd: a.aiCostUsd + r.aiCostUsd,
        sanctions: a.sanctions + r.sanctions,
      }), { activeMembers: 0, newMembers: 0, voiceMinutes: 0, aiRequests: 0, aiCostUsd: 0, sanctions: 0 });
      res.json({ days: rows.length, windowDays: days, totals, daily: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // API Admin pour voir les réglages (backend only, nécessite TOKEN en header pour sécurité basique)
  app.get('/api/settings', async (req, res) => {
    const auth = req.headers['authorization'];
    const expected = process.env.ADMIN_API_KEY || config.adminApiKey;
    if (!expected || auth !== expected) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const Setting = require('./database/models/Setting');
      const all = await Setting.find({});
      res.json(all);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  const port = config.port;
  app.listen(port, () => {
    logger.info(`[Server] Express démarré sur le port ${port}`);
  }).on('error', (err) => {
    logger.error(`[Server] Erreur démarrage : ${err.message}`);
  });
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

module.exports = { startServer };
