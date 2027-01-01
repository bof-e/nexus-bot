const { EmbedBuilder } = require('discord.js');
const randomResponses = require('./randomResponses');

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
    .setDescription(String(description || '').slice(0, 4000));
}

function success(title, description) {
  return base(COLORS.success)
    .setTitle(`${EMOJIS.success} ${title}`)
    .setDescription(String(description || '').slice(0, 4000));
}

function profile(user, dbUser, stats = {}, badges = []) {
  const { levelFromXP, progressPercent, progressBar, rankName, xpForNextLevel } = require('./levelCalc');
  const xp = dbUser?.xp || 0;
  const level = levelFromXP(xp);
  const pct = progressPercent(xp);
  const bar = progressBar(pct);
  const rank = rankName(level);
  const nextXP = xpForNextLevel(level);

  const topGames = Object.entries(stats || {})
    .filter(([k]) => !k.endsWith('_start'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([game, secs], i) => {
      const h = Math.floor(secs / 3600);
      const m = Math.floor((secs % 3600) / 60);
      const medal = ['🥇', '🥈', '🥉'][i] || '▫️';
      return `${medal} **${game}** · ${h}h ${m}m`;
    });

  const badgeDisplay = badges.length
    ? `${badges.slice(0, 8).map(b => b.emoji).join(' ')} (${badges.length})`
    : '_Aucun badge débloqué_';

  const nameToDisplay = user.displayName || user.username;
  const coins = (dbUser?.coins ?? 0).toLocaleString();
  const rep = dbUser?.reputation ?? 0;
  const streak = dbUser?.dailyStreak ?? 0;
  const createdTs = dbUser?.createdAt ? Math.floor(dbUser.createdAt / 1000) : Math.floor(Date.now() / 1000);

  return base(COLORS.xp)
    .setAuthor({ name: `Profil de ${nameToDisplay}`, iconURL: user.displayAvatarURL() })
    .setThumbnail(user.displayAvatarURL({ size: 128 }))
    .addFields(
      {
        name: `✨ Niveau ${level} — ${rank}`,
        value: `\`${bar}\` **${pct}%**\n${xp.toLocaleString()} / ${nextXP.toLocaleString()} XP`,
        inline: false,
      },
      {
        name: '💼 Économie & Social',
        value: `🪙 **${coins}** coins\n⭐ **${rep}** réputation\n🔥 **${streak} j** de streak`,
        inline: true,
      },
      {
        name: '🎮 Top jeux',
        value: topGames.length ? topGames.join('\n') : '_Aucune session_',
        inline: true,
      },
      {
        name: '🏅 Badges',
        value: `${badgeDisplay}\n📅 Membre depuis <t:${createdTs}:D>`,
        inline: false,
      },
    )
    .setFooter({ text: `Nexus · Profil (${user.id})` });
}

function leaderboard(entries, guildName) {
  const medals = ['🥇', '🥈', '🥉'];
  const { levelFromXP } = require('./levelCalc');

  const lines = entries.map((e, i) => {
    const level = levelFromXP(e.xp);
    const medal = medals[i] || `**${i + 1}.**`;
    return `${medal} <@${e.discordId}> — Nv.**${level}** · ${e.xp.toLocaleString()} XP`;
  });

  return base(COLORS.gold)
    .setTitle(`${EMOJIS.trophy} Classement — ${guildName}`)
    .setDescription(lines.join('\n') || '_Aucun membre classé_')
    .setFooter({ text: 'Nexus · Classement XP' });
}

function quiz(question, rarityColor = COLORS.gaming, timeoutSec = 30) {
  const typeLabel = question.type === 'multiple_choice' ? 'QCM' : 'Réponse libre';
  return base(rarityColor)
    .setTitle(`🧠 Quiz · ${question.category}`)
    .setDescription(`**${question.question}**`)
    .addFields(
      { name: '⭐ Rareté', value: `${question.rarity || 'Normal'} (${question.difficulty || 'Standard'})`, inline: true },
      { name: '✨ Récompense', value: `**+${question.xp} XP**`, inline: true },
      { name: '⏰ Temps', value: `**${timeoutSec}s**`, inline: true },
    )
    .setFooter({ text: `Nexus · Quiz (${typeLabel})` });
}

function poll(question, options, timeLabel = 'Expire dans 24h', multiple = false) {
  const modeLabel = multiple
    ? '✅ Choix multiple — tu peux voter pour plusieurs options'
    : '1️⃣ Choix unique — voter pour une autre option retire la précédente';
  return base(COLORS.info)
    .setTitle(`${EMOJIS.stats} Sondage : ${question}`)
    .setDescription(options.map((opt, i) => `${numberEmoji(i)} ${opt}`).join('\n'))
    .addFields({ name: '⚙️ Mode', value: modeLabel, inline: false })
    .setFooter({ text: `Nexus · ${timeLabel}` });
}

function numberEmoji(i) {
  const emojis = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣','🔟'];
  return emojis[i] ?? `${i + 1}.`;
}

function pollResult(question, options, reactions) {
  const lines = options.map((opt, i) => {
    const emoji   = numberEmoji(i);
    const reaction = reactions?.find(rx => rx.emoji.name === emoji);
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
    .setFooter({ text: `Nexus · ${total} vote${total !== 1 ? 's' : ''} · Sondage clôturé` });
}

function recap(hours, gameData) {
  const entries = Object.entries(gameData).sort((a, b) => b[1].count - a[1].count).slice(0, 5);
  if (!entries.length) {
    return base(COLORS.info)
      .setTitle(`${EMOJIS.stats} Récap Gaming — ${hours}h`)
      .setDescription('_Aucune session de jeu sur cette période._')
      .setFooter({ text: 'Nexus · Récap automatique' });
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
    .setFooter({ text: 'Nexus · Récap automatique' });
}

function topGames(hours, entries) {
  if (!entries.length) {
    return base(COLORS.gold)
      .setTitle(`📈 Top 5 jeux — ${hours}h`)
      .setDescription('_Aucune activité de jeu sur cette période._')
      .setFooter({ text: 'Nexus · Stats quotidiennes' });
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = entries.map(([game, data], i) => {
    const medal = medals[i] || `**${i + 1}.**`;
    const secs = data.totalSeconds || 0;
    const dur = secs > 0 ? ` · ${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m` : '';
    return `${medal} **${game}** — ${data.count} session${data.count > 1 ? 's' : ''}${dur}`;
  });
  return base(COLORS.gold)
    .setTitle(`📈 Top 5 jeux — ${hours}h`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'Nexus · Stats quotidiennes' });
}

function gameUpdate(game, title, link, summary = '') {
  const parts = [`**${title}**`];
  if (summary) parts.push(`\n${String(summary).slice(0, 1200)}`);
  if (link) parts.push(`\n[🔗 Lire l'annonce complète](${link})`);
  return base(COLORS.event)
    .setTitle(`🔔 Actualité — ${game}`)
    .setDescription(parts.join('').slice(0, 4000))
    .setFooter({ text: 'Nexus · Veille RSS' });
}

function duelChallenge(challenger, target) {
  return base(COLORS.event)
    .setTitle('⚔️ Duel — Pierre · Feuille · Ciseaux')
    .setDescription(
      `<@${challenger.id}> défie <@${target.id}> en duel !\n\n` +
      'Choisissez votre coup en privé une fois le défi accepté.'
    )
    .setFooter({ text: 'Nexus · Duels' });
}

function duelResult(winner, loser, winnerChoice = null, loserChoice = null, xp = 0) {
  const line = randomResponses.get('duelWin', null, {
    winner: winner.username || winner.displayName || 'Vainqueur',
    loser: loser.username || loser.displayName || 'Adversaire',
    xp,
  });
  const embed = base(COLORS.gold)
    .setTitle('🏆 Duel terminé')
    .setDescription(line)
    .addFields(
      { name: '🥇 Vainqueur', value: `<@${winner.id}>${winnerChoice ? ` (${winnerChoice})` : ''}`, inline: true },
      { name: '🥈 Adversaire', value: `<@${loser.id}>${loserChoice ? ` (${loserChoice})` : ''}`, inline: true },
    )
    .setFooter({ text: 'Nexus · Duels' });
  if (xp > 0) embed.addFields({ name: '✨ Gain', value: `**+${xp} XP**`, inline: true });
  return embed;
}

function welcome(user, memberCount = 0) {
  const name = user.displayName || user.username;
  const intro = randomResponses.get('welcome', null, { user: name });
  const embed = base(COLORS.success)
    .setTitle('👋 Bienvenue sur le serveur')
    .setDescription(intro)
    .addFields({
      name: '🧭 Pour bien démarrer',
      value: '• `/profil` pour voir ta fiche\n• `/daily` pour ton bonus quotidien\n• `/aide` pour toutes les commandes',
      inline: false,
    })
    .setFooter({
      text: memberCount > 0 ? `Nexus · Membre #${memberCount}` : 'Nexus · Accueil',
    });
  if (typeof user.displayAvatarURL === 'function') {
    embed.setThumbnail(user.displayAvatarURL({ size: 128 }));
  }
  return embed;
}

function aniboard(entries, guildName) {
  if (!entries.length) {
    return base(0xE8366A)
      .setTitle('🎌 AniList — ' + guildName)
      .setDescription('_Aucune donnée disponible._')
      .setFooter({ text: 'Nexus · AniList' });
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
    .setFooter({ text: 'Nexus · Classement AniList · /register pour rejoindre' });
}

module.exports = {
  base, error, success, profile, leaderboard, quiz, poll, numberEmoji, COLORS, EMOJIS,
  pollResult,
  recap,
  topGames,
  gameUpdate,
  duelChallenge,
  duelResult,
  welcome,
  aniboard,
};
