const { EmbedBuilder } = require('discord.js');

const COLORS = {
  xp:      0x7F77DD, // Violet Nexus
  gold:    0xF1C40F, // Or
  success: 0x2ECC71, // Vert émeraude
  error:   0xE74C3C, // Rouge alizarine
  info:    0x3498DB, // Bleu belize
  gaming:  0x9B59B6, // Améthyste
  neutral: 0x95A5A6, // Gris béton
  event:   0xE67E22, // Carotte
  mythic:  0xFF0000, // Rouge pur
  legend:  0xFF8000, // Orange légendaire
};

const EMOJIS = {
  success: '✅',
  error:   '❌',
  info:    'ℹ️',
  xp:      '✨',
  gold:    '🪙',
  gaming:  '🎮',
  event:   '🔥',
  stats:   '📊',
  trophy:  '🏆',
  medal:   '🏅',
};

function base(color = COLORS.info) {
  return new EmbedBuilder()
    .setColor(color)
    .setTimestamp();
}

function error(title, description) {
  return base(COLORS.error)
    .setTitle(`${EMOJIS.error} ${title}`)
    .setDescription(description);
}

function success(title, description) {
  return base(COLORS.success)
    .setTitle(`${EMOJIS.success} ${title}`)
    .setDescription(description);
}

function profile(user, dbUser, stats, badges) {
  const { levelFromXP, progressPercent, progressBar, rankName, xpForNextLevel } = require('./levelCalc');
  const level = levelFromXP(dbUser.xp);
  const pct = progressPercent(dbUser.xp);
  const bar = progressBar(pct);
  const rank = rankName(level);
  const nextXP = xpForNextLevel(level);

  const topGames = Object.entries(stats)
    .filter(([k]) => !k.endsWith('_start'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([game, secs], i) => {
      const h = Math.floor(secs / 3600);
      const m = Math.floor((secs % 3600) / 60);
      const medal = ['🥇', '🥈', '🥉'][i] || '▫️';
      return `${medal} **${game}** — ${h}h ${m}m`;
    });

  const badgeDisplay = badges.length
    ? badges.slice(0, 6).map(b => b.emoji).join(' ')
    : '_Aucun badge pour l\'instant_';

  const nameToDisplay = user.displayName || user.username;

  return base(COLORS.xp)
    .setAuthor({ name: `Profil de ${nameToDisplay}`, iconURL: user.displayAvatarURL() })
    .setThumbnail(user.displayAvatarURL({ size: 128 }))
    .addFields(
      { name: `✨ Niveau ${level} — ${rank}`, value: `\`${bar}\` **${pct}%**\n(${dbUser.xp.toLocaleString()} / ${nextXP.toLocaleString()} XP)`, inline: false },
      { name: '🏆 Top jeux', value: topGames.length ? topGames.join('\n') : '_Aucune session enregistrée_', inline: true },
      { name: '🏅 Badges', value: badgeDisplay, inline: true },
      { name: '📊 Statistiques', value: `🔥 Streak : **${dbUser.dailyStreak}j**\n📅 Arrivée : <t:${Math.floor(dbUser.createdAt / 1000)}:D>`, inline: false },
    )
    .setFooter({ text: `ID: ${user.id} · Nexus Systems` });
}

function leaderboard(entries, guildName) {
  const medals = ['🥇', '🥈', '🥉'];
  const { levelFromXP, rankName } = require('./levelCalc');

  const lines = entries.map((e, i) => {
    const level = levelFromXP(e.xp);
    const rank = rankName(level);
    const medal = medals[i] || `**${i + 1}.**`;
    return `${medal} <@${e.discordId}> — Nv.**${level}** · ${e.xp.toLocaleString()} XP`;
  });

  return base(COLORS.gold)
    .setTitle(`${EMOJIS.trophy} Classement — ${guildName}`)
    .setDescription(lines.join('\n') || '_Aucun membre classé_')
    .setFooter({ text: 'Nexus · Mis à jour en temps réel' });
}

function quiz(question, rarityColor = COLORS.gaming, timeoutSec = 30) {
  return base(rarityColor)
    .setTitle(`🧠 Quiz : ${question.category} [${question.rarity}]`)
    .setDescription(`**${question.question}**\n\n` +
      `📊 Difficulté : **${question.difficulty}**\n` +
      `✨ Récompense : **${question.xp} XP**\n` +
      `⏰ Temps : **${timeoutSec}s**`)
    .setFooter({ text: `Type: ${question.type} · Nexus Quiz` });
}

function poll(question, options, timeLabel = 'Expire dans 24h', multiple = false) {
  const modeLabel = multiple
    ? '✅ Choix multiple — tu peux voter pour plusieurs options'
    : '1️⃣ Choix unique — voter pour une autre option retire la précédente';
  return base(COLORS.info)
    .setTitle(`${EMOJIS.stats} Sondage : ${question}`)
    .setDescription(options.map((opt, i) => `${numberEmoji(i)} ${opt}`).join('\n'))
    .addFields({ name: '⚙️ Mode', value: modeLabel, inline: false })
    .setFooter({ text: timeLabel });
}

function numberEmoji(i) {
  const emojis = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'];
  return emojis[i] ?? `${i + 1}.`;
}

// ─── Helpers embed finaux ───────────────────────────────────────────────────

/**
 * BUG FIX: pollResult retournait toujours '...' — implémentation réelle des résultats.
 * @param {string} question
 * @param {string[]} options
 * @param {Collection} reactions - message.reactions.cache de Discord.js
 */
function pollResult(question, options, reactions) {
  const lines = options.map((opt, i) => {
    const emoji   = numberEmoji(i);
    const reaction = reactions?.find(rx => rx.emoji.name === emoji);
    // -1 pour retirer la réaction initiale du bot lui-même
    const count   = Math.max(0, (reaction?.count ?? 1) - 1);
    return `${emoji} **${opt}** — ${count} vote${count !== 1 ? 's' : ''}`;
  });
  const total = lines.reduce((s, _, i) => {
    const reaction = reactions?.find(rx => rx.emoji.name === numberEmoji(i));
    return s + Math.max(0, (reaction?.count ?? 1) - 1);
  }, 0);
  return base(COLORS.success)
    .setTitle(`${EMOJIS.stats} Résultats : ${question}`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: `${total} vote${total !== 1 ? 's' : ''} au total · Sondage clôturé` })
    .setTimestamp();
}

/**
 * BUG FIX: recap retournait toujours '...' — résumé des sessions gaming sur la période.
 * @param {number} hours   - Fenêtre en heures
 * @param {Object} gameData - { gameName: { count, totalSeconds, lastPlayed } }
 */
function recap(hours, gameData) {
  const entries = Object.entries(gameData).sort((a, b) => b[1].count - a[1].count).slice(0, 5);
  if (!entries.length) {
    return base(COLORS.info)
      .setTitle(`${EMOJIS.stats} Récap Gaming — ${hours}h`)
      .setDescription('_Aucune session de jeu dans cette période._')
      .setTimestamp();
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = entries.map(([game, data], i) => {
    const h = Math.floor(data.totalSeconds / 3600);
    const m = Math.floor((data.totalSeconds % 3600) / 60);
    const medal = medals[i] || `**${i + 1}.**`;
    return `${medal} **${game}** — ${data.count} session${data.count > 1 ? 's' : ''} · ${h}h ${m}m`;
  });
  return base(COLORS.info)
    .setTitle(`${EMOJIS.stats} Récap Gaming — ${hours}h`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Nexus · Récap automatique' })
    .setTimestamp();
}

/**
 * BUG FIX: topGames retournait toujours '...' — classement des jeux les plus joués.
 * @param {number} hours   - Fenêtre en heures
 * @param {Array}  entries - [[gameName, { count, totalSeconds }], ...]
 */
function topGames(hours, entries) {
  if (!entries.length) {
    return base(COLORS.gold)
      .setTitle(`📈 Top 5 jeux — ${hours}h`)
      .setDescription('_Aucune activité de jeu dans cette période._')
      .setTimestamp();
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = entries.map(([game, data], i) => {
    const medal = medals[i] || `**${i + 1}.**`;
    return `${medal} **${game}** — ${data.count} session${data.count > 1 ? 's' : ''}`;
  });
  return base(COLORS.gold)
    .setTitle(`📈 Top 5 jeux — ${hours}h`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Nexus · Stats quotidiennes' })
    .setTimestamp();
}

module.exports = { 
  base, error, success, profile, leaderboard, quiz, poll, numberEmoji, COLORS, EMOJIS,
  pollResult,
  recap,
  topGames,
  gameUpdate: (g, t, l, summary = '') => {
    const desc = [
      `**${t}**`,
      summary ? `\n${String(summary).slice(0, 1200)}` : '',
      l ? `\n[🔗 Lire l'annonce complète](${l})` : '',
    ].filter(Boolean).join('');
    return base(COLORS.event)
      .setTitle(`🔔 Mise à jour — ${g}`)
      .setDescription(desc.slice(0, 4000))
      .setTimestamp();
  },
  duelChallenge: (c, t) => base(COLORS.event).setTitle('⚔️ Défi lancé !').setDescription(`<@${c.id}> vs <@${t.id}>`),
  duelResult: (w, l, wc, lc, xp) => base(COLORS.gold).setTitle('⚔️ Résultat du duel').setDescription(`<@${w.id}> a gagné !`),
  welcome: (u, x) => {
    const name = u.displayName || u.username;
    return base(COLORS.success).setTitle('👋 Bienvenue !').setDescription(`Salut ${name} !`);
  },
  // BUG FIX: aniboard était un stub vide — les stats ne s'affichaient jamais
  aniboard: (entries, guildName) => {
    if (!entries.length) {
      return base(0xE8366A).setTitle('🎌 AniList — ' + guildName)
        .setDescription('_Aucune donnée disponible._');
    }
    const MEDALS = ['🥇', '🥈', '🥉'];
    const lines = entries.map((e, i) => {
      const h = Math.floor(e.minutesWatched / 60);
      const m = e.minutesWatched % 60;
      const medal = MEDALS[i] || `**${i + 1}.**`;
      return `${medal} **[${e.username}](${e.siteUrl})** — ${h}h ${m}m · ${e.episodesWatched} ép. · ${e.completed} séries`;
    });
    return base(0xE8366A)
      .setTitle('🎌 AniList — ' + guildName)
      .setDescription(lines.join('\n'))
      .setFooter({ text: 'Nexus · Classement AniList · /register pour rejoindre' })
      .setTimestamp();
  }
};
