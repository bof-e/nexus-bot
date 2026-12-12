const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const Tournament   = require('../../database/models/Tournament');
const Features     = require('../../services/ai/Features');
const XPService    = require('../../services/XPService');
const UserRepository = require('../../database/UserRepository');
const embedBuilder = require('../../utils/embedBuilder');
const logger       = require('../../utils/logger');
const { portoNovoDateParts, portoNovoDayBounds } = require('../../utils/dateTime');

// Inscription par boutons : tour_join_<id> / tour_leave_<id> / tour_start_<id>
const OPEN_MS = 24 * 3600_000; // inscriptions ouvertes 24 h max

// Récompenses de tournoi (bornées)
const REWARD_XP    = 150;
const REWARD_COINS = 100;
const MAX_REWARDED_PER_DAY = 2;
const MAX_CREATED_PER_DAY = 3;

const FR_DAYS = {
  dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6,
};

/**
 * Parse une date/heure saisie par un membre (heure Porto-Novo = UTC+1) :
 * - durée relative : "30m", "2h"
 * - heure seule : "20h", "20h30", "20:30"
 * - "demain 20h", "samedi 20h30"
 * - "DD/MM/YYYY HH:mm" ou ISO
 */
function parseTournamentStart(raw, now = Date.now()) {
  if (!raw) return new Date(now + OPEN_MS);
  const s = String(raw).trim().toLowerCase();
  if (!s) return new Date(now + OPEN_MS);

  const rel = s.match(/^(\d+)\s*(m|min|h|j|d)$/);
  if (rel) {
    const n = Number(rel[1]);
    const mult = rel[2].startsWith('m') ? 60_000 : rel[2] === 'h' ? 3600_000 : 86400_000;
    return new Date(now + n * mult);
  }

  const p = portoNovoDateParts(new Date(now));
  const localMidnightUtc = Date.UTC(p.year, p.month - 1, p.day); // minuit UTC de la date locale

  // "demain 20h30" / "samedi 20h" / "20h30" / "20:30"
  const dayTime = s.match(/^(?:(aujourd'?hui|demain|dimanche|lundi|mardi|mercredi|jeudi|vendredi|samedi)\s+)?(\d{1,2})\s*(?:h|:)\s*(\d{0,2})$/);
  if (dayTime) {
    const dayTok = dayTime[1];
    const hour = Number(dayTime[2]);
    const min = dayTime[3] ? Number(dayTime[3]) : 0;
    if (hour > 23 || min > 59) return null;

    let dayOffset = 0;
    if (dayTok === 'demain') {
      dayOffset = 1;
    } else if (dayTok && dayTok in FR_DAYS) {
      const curDow = new Date(localMidnightUtc).getUTCDay();
      dayOffset = (FR_DAYS[dayTok] - curDow + 7) % 7;
      if (dayOffset === 0) {
        const candidate = localMidnightUtc - 3600_000 + hour * 3600_000 + min * 60_000;
        if (candidate <= now) dayOffset = 7;
      }
    }
    let ts = localMidnightUtc - 3600_000 + dayOffset * 86400_000 + hour * 3600_000 + min * 60_000;
    if (!dayTok && ts <= now) ts += 86400_000;
    return new Date(ts);
  }

  // "DD/MM/YYYY HH:mm" ou "DD/MM HHhMM"
  const frDate = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?:\s+(\d{1,2})\s*(?:h|:)\s*(\d{0,2}))?$/);
  if (frDate) {
    const day = Number(frDate[1]);
    const month = Number(frDate[2]);
    const year = frDate[3] ? Number(frDate[3]) : p.year;
    const hour = frDate[4] ? Number(frDate[4]) : 20;
    const min = frDate[5] ? Number(frDate[5]) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59) return null;
    const ts = Date.UTC(year, month - 1, day) - 3600_000 + hour * 3600_000 + min * 60_000;
    return isNaN(ts) ? null : new Date(ts);
  }

  const parsed = new Date(raw);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function bracketEmbed(t) {
  const players = t.players.map((id, i) => `${i + 1}. <@${id}>`).join('\n') || 'Personne pour l\'instant';
  return embedBuilder.base(0xE74C3C)
    .setTitle(`🏆 TOURNOI — ${t.game}`)
    .setDescription(
      `**Format :** ${t.format === 'double' ? 'Double élimination' : 'Élimination simple'}\n` +
      `**Début :** <t:${Math.floor(t.startsAt.getTime() / 1000)}:R>\n**Max :** ${t.maxPlayers} joueurs\n\n` +
      `**Participants (${t.players.length}/${t.maxPlayers}) :**\n${players}`
    )
    .setFooter({ text: `Organisateur : ${t.organizerId}` })
    .setTimestamp();
}

// ─────────────────────────────────────────────────────────────────────────────
// Bracket : chaque match = { id, phase('w'|'l'|'final'), round, a, b,
//   aFrom, bFrom (id du match dont le gagnant remplit le slot), winner, nextWin }
// Les slots a/b sont remplis à la volée quand le match source est décidé.
// Un match avec un slot vide définitif (bye) est résolu automatiquement.
// ─────────────────────────────────────────────────────────────────────────────

function _addMatch(bracket, phase, round, a, b, aFrom, bFrom) {
  const m = {
    id: bracket.matches.length + 1,
    num: bracket.matches.length + 1,
    phase, round,
    a: a || null, b: b || null,
    aFrom: aFrom || null, bFrom: bFrom || null,
    winner: null, nextWin: null,
  };
  bracket.matches.push(m);
  return m;
}

/** Construit un mini-bracket à partir de seeds littéraux (phase 'l' ou test). */
function _buildSeededRounds(bracket, phase, seeds) {
  let sources = null;
  let participants = [...seeds];
  let round = 1;
  while (participants.length > 1) {
    const ms = [];
    for (let i = 0; i < participants.length; i += 2) {
      if (!sources) ms.push(_addMatch(bracket, phase, round, participants[i], participants[i + 1] || null));
      else ms.push(_addMatch(bracket, phase, round, null, null, sources[i]?.id || null, sources[i + 1]?.id || null));
    }
    sources = ms;
    participants = ms;
    round++;
  }
  return sources; // matches du dernier round (1 seul)
}

/** Relie chaque match au match de la ronde suivante (nextWin). */
function _linkNextWins(bracket, phase) {
  const byRound = new Map();
  for (const m of bracket.matches.filter(x => x.phase === phase)) {
    if (!byRound.has(m.round)) byRound.set(m.round, []);
    byRound.get(m.round).push(m);
  }
  const rounds = [...byRound.keys()].sort((a, b) => a - b);
  for (let r = 0; r < rounds.length - 1; r++) {
    const cur = byRound.get(rounds[r]);
    const nxt = byRound.get(rounds[r + 1]);
    cur.forEach((m, i) => { m.nextWin = nxt[Math.floor(i / 2)]?.id || null; });
  }
}

/** Bye : un match dont le slot b est vide pour de bon (pas de bFrom) est gagné par a. */
function _maybeAuto(bracket, m) {
  if (m.winner || !m.a || m.b || m.bFrom) return false;
  m.winner = m.a;
  _onMatchDone(bracket, m);
  return true;
}

/** Crée la finale des champions (WB vs LB) pour la double élimination. */
function _createFinal(bracket) {
  if (bracket.champion || bracket.matches.some(m => m.phase === 'final')) return;
  _addMatch(bracket, 'final', 1, bracket.wbChamp, bracket.lbChamp || null);
}

/**
 * Double élimination simplifiée : le winners bracket désigne un champion ;
 * TOUS les autres joueurs (un seul échec chacun) passent par un losers
 * bracket en élimination simple, puis finale WB-champ vs LB-champ.
 */
function _startLosersBracket(bracket) {
  const queue = bracket.lbQueue || [];
  if (!queue.length) { bracket.champion = bracket.wbChamp; return; }
  if (queue.length === 1) { bracket.lbChamp = queue[0]; _createFinal(bracket); return; }
  _buildSeededRounds(bracket, 'l', queue);
  _linkNextWins(bracket, 'l');
  // Byes éventuels dans le losers bracket
  for (const m of bracket.matches.filter(x => x.phase === 'l')) _maybeAuto(bracket, m);
}

/** Propage le résultat d'un match : remplit les slots suivants, byes, phases. */
function _onMatchDone(bracket, m) {
  const w = m.winner;
  if (!w) return;

  // Remplit les slots a/b des matches qui attendaient ce résultat
  for (const n of bracket.matches) {
    if (n.winner) continue;
    let touched = false;
    if (n.aFrom === m.id && n.a == null) { n.a = w; touched = true; }
    if (n.bFrom === m.id && n.b == null) { n.b = w; touched = true; }
    if (touched) _maybeAuto(bracket, n);
  }

  if (m.phase === 'w') {
    // Perdant d'un match du winners bracket → losers bracket (double elim)
    const loser = m.a === w ? m.b : m.a;
    if (loser && bracket.format === 'double') (bracket.lbQueue = bracket.lbQueue || []).push(loser);
    if (!m.nextWin) {
      // Dernier match du winners bracket
      bracket.wbChamp = w;
      if (bracket.format === 'simple') bracket.champion = w;
      else _startLosersBracket(bracket);
    }
  } else if (m.phase === 'l') {
    if (!m.nextWin) {
      // Dernier match du losers bracket → finale
      bracket.lbChamp = w;
      _createFinal(bracket);
    }
  } else if (m.phase === 'final') {
    bracket.champion = w;
    bracket.runnerUp = m.a === w ? m.b : m.a;
  }
}

/**
 * Construit le bracket complet au lancement.
 * 'simple' : élimination simple à byes.
 * 'double' : winners bracket ; losers bracket + finale générés à la volée.
 */
function buildBracket(players, format = 'simple') {
  const bracket = { format, matches: [], champion: null, runnerUp: null, wbChamp: null, lbChamp: null, lbQueue: [] };
  if (players.length < 2) return bracket;

  _buildSeededRounds(bracket, 'w', [...players].sort(() => Math.random() - 0.5));
  _linkNextWins(bracket, 'w');

  // Résout les byes initiaux (peut en cascade si un bye affronte un autre bye)
  let progress = true;
  while (progress) {
    progress = false;
    for (const m of bracket.matches) if (_maybeAuto(bracket, m)) progress = true;
  }
  return bracket;
}

/** Matches encore jouables (2 participants connus, pas de résultat). */
function playableMatches(bracket) {
  return (bracket?.matches || []).filter(m => !m.winner && m.a && m.b);
}

function progressEmbed(t) {
  const b = t.bracket || { matches: [] };
  const tag = (m) => m.phase === 'w' ? `W${m.round}` : m.phase === 'l' ? `L${m.round}` : 'F';
  // Les matchs en attente de résultat d'abord (ce sont ceux qu'on joue),
  // puis les derniers résultats pour le suivi.
  const pending = b.matches.filter(m => !m.winner);
  const recent = b.matches.filter(m => m.winner).slice(-5);
  const lines = pending.map(m =>
    m.a && m.b
      ? `⚔️ **#${m.num}** [${tag(m)}] <@${m.a}> vs <@${m.b}>`
      : `⏳ **#${m.num}** [${tag(m)}] en attente`
  );
  if (recent.length) {
    lines.push('', '*Derniers résultats :*');
    for (const m of recent) {
      const loser = m.a === m.winner ? m.b : m.a;
      lines.push(`✅ **#${m.num}** [${tag(m)}] <@${m.winner}> bat <@${loser || 'bye'}>`);
    }
  }
  const done = b.matches.filter(m => m.winner).length;
  const desc = (lines.join('\n') || 'Bracket en cours de génération…').slice(0, 3800);
  return embedBuilder.base(0xE74C3C)
    .setTitle(`🏁 TOURNOI EN COURS — ${t.game}`)
    .setDescription(
      `**Format :** ${t.format === 'double' ? 'Double élimination' : 'Élimination simple'} · **Progression :** ${done}/${b.matches.length} matchs\n\n` + desc +
      `\n\n_Résultat d'un match : \`/tournoi match <numéro> <@gagnant>\`_`
    )
    .setFooter({ text: `Organisateur : ${t.organizerId}` })
    .setTimestamp();
}

async function announceChampion(t, client) {
  const champ = t.bracket?.champion;
  if (!champ) return;
  const { start, end } = portoNovoDayBounds();
  const rewardedToday = await Tournament.countDocuments({
    guildId: t.guildId,
    rewardedAt: { $gte: start, $lt: end },
  }).catch(() => 0);

  const claimed = await Tournament.updateOne(
    { _id: t._id, rewardedAt: null },
    { $set: { rewardedAt: new Date() } }
  ).catch(() => null);
  if (!claimed?.modifiedCount) return;

  const guild = client.guilds.cache.get(t.guildId);
  const member = guild ? await guild.members.fetch(champ).catch(() => null) : null;
  const name = member?.user?.username || champ;
  const grantRewards = rewardedToday < MAX_REWARDED_PER_DAY;
  if (grantRewards) {
    try {
      await XPService.addXP(champ, name, REWARD_XP, guild);
      await UserRepository.addCoins(champ, REWARD_COINS, name);
    } catch (e) {
      logger.warn(`[Tournoi] Récompenses : ${e.message}`);
    }
  }
  const channel = await client.channels.fetch(t.channelId).catch(() => null);
  if (channel?.isTextBased()) {
    const runnerUp = t.bracket?.runnerUp;
    await channel.send({
      embeds: [embedBuilder.base(0xF1C40F)
        .setTitle('🏆 TOURNOI TERMINÉ')
        .setDescription(
          `**<@${champ}>** remporte **${t.game}** !\n` +
          (runnerUp ? `Finaliste malheureux : <@${runnerUp}>.\n` : '') +
          (grantRewards
            ? `Récompenses : **+${REWARD_XP} XP** et **+${REWARD_COINS} coins**. GG à tous !`
            : `Plafond quotidien de récompenses atteint — gloire éternelle et respect du serveur !`)
        )
        .setTimestamp()],
      allowedMentions: { users: [champ] },
    }).catch(() => {});
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('tournoi')
    .setDescription('🏆 Tournois auto-organisés')
    .addSubcommand(s => s.setName('creer')
      .setDescription('Créer un tournoi (inscriptions par bouton)')
      .addStringOption(o => o.setName('jeu').setDescription('Le jeu').setRequired(true))
      .addStringOption(o => o.setName('format').setDescription('Format').setRequired(false)
        .addChoices({ name: 'Élimination simple', value: 'simple' }, { name: 'Double élimination', value: 'double' }))
      .addIntegerOption(o => o.setName('max_joueurs').setDescription('Nb max de participants').setRequired(false))
      .addStringOption(o => o.setName('debut').setDescription('Date/heure de début (ex: "samedi 20h", "2h", "25/12 21h")').setRequired(false)))
    .addSubcommand(s => s.setName('match')
      .setDescription('Déclarer le résultat d\'un match en cours')
      .addIntegerOption(o => o.setName('numero').setDescription('Numéro du match (voir le tableau)').setRequired(true))
      .addUserOption(o => o.setName('gagnant').setDescription('Joueur gagnant').setRequired(true)))
    .addSubcommand(s => s.setName('resultat')
      .setDescription('Forcer le vainqueur d\'un tournoi en cours (organisateur)')
      .addStringOption(o => o.setName('gagnant').setDescription('ID ou @ du gagnant').setRequired(true)))
    .setDMPermission(false),

  async execute(interaction, client) {
    if (!(await Features.isEnabled('tournois'))) {
      return interaction.reply({ content: 'Les tournois ne sont pas activés (`/config ia tournois true`).', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();

    if (sub === 'creer') {
      const game = interaction.options.getString('jeu').slice(0, 60);
      const format = interaction.options.getString('format') || 'simple';
      const maxPlayers = Math.min(Math.max(interaction.options.getInteger('max_joueurs') || 16, 2), 64);
      const debutStr = interaction.options.getString('debut');
      const startsAt = parseTournamentStart(debutStr);
      if (!startsAt || startsAt.getTime() <= Date.now() + 60_000) {
        return interaction.reply({
          content: '❌ Date/heure invalide ou déjà passée. Exemples valides : `"samedi 20h"`, `"demain 21h30"`, `"2h"`, `"25/12 20h"`.',
          flags: MessageFlags.Ephemeral,
        });
      }
      const { start, end } = portoNovoDayBounds();
      const createdToday = await Tournament.countDocuments({
        guildId: interaction.guild.id,
        createdAt: { $gte: start, $lt: end },
      }).catch(() => 0);
      if (createdToday >= MAX_CREATED_PER_DAY) {
        return interaction.reply({
          content: `❌ Limite quotidienne atteinte (${MAX_CREATED_PER_DAY} tournois créés par jour sur ce serveur).`,
          flags: MessageFlags.Ephemeral,
        });
      }
      try { await interaction.deferReply(); } catch { return; }
      const t = await Tournament.create({
        guildId: interaction.guild.id, channelId: interaction.channelId,
        organizerId: interaction.user.id, game, format, teamSize: 1, maxPlayers, startsAt,
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`tour_join_${t._id}`).setLabel('S\'inscrire').setStyle(ButtonStyle.Success).setEmoji('✅'),
        new ButtonBuilder().setCustomId(`tour_leave_${t._id}`).setLabel('Se désinscrire').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`tour_start_${t._id}`).setLabel('Lancer le tournoi').setStyle(ButtonStyle.Primary).setEmoji('🚀'),
      );
      const msg = await interaction.channel.send({ embeds: [bracketEmbed(t)], components: [row], allowedMentions: { parse: [] } }).catch(() => null);
      if (msg) { t.messageId = msg.id; await t.save().catch(() => {}); }
      return interaction.editReply({ content: `✅ Tournoi créé : <#${interaction.channelId}>` });
    }

    if (sub === 'match' || sub === 'resultat') {
      const t = await Tournament.findOne({ guildId: interaction.guild.id, status: 'en_cours' }).sort({ createdAt: -1 });
      if (!t) return interaction.reply({ content: 'Aucun tournoi en cours.', flags: MessageFlags.Ephemeral });
      if (interaction.user.id !== t.organizerId && !interaction.member.permissions.has(PermissionFlagsBits.ManageEvents)) {
        return interaction.reply({ content: 'Seul l\'organisateur peut déclarer les résultats.', flags: MessageFlags.Ephemeral });
      }

      if (sub === 'resultat') {
        // Déclaration manuelle du champion (garde-fou organisateur)
        const raw = interaction.options.getString('gagnant');
        const winnerId = raw.replace(/\D/g, '');
        if (!winnerId || !t.players.includes(winnerId)) {
          return interaction.reply({ content: 'Le vainqueur doit être inscrit au tournoi.', flags: MessageFlags.Ephemeral });
        }
        if (t.players.length < 2) {
          return interaction.reply({ content: 'Il faut au moins deux participants pour attribuer une récompense.', flags: MessageFlags.Ephemeral });
        }
        t.status = 'termine';
        t.winnerId = winnerId;
        if (!t.bracket) t.bracket = { matches: [] };
        t.bracket.champion = winnerId;
        t.markModified('bracket');
        await t.save();
        await announceChampion(t, client);
        return interaction.reply({
          embeds: [embedBuilder.base(0xF1C40F).setTitle('🏆 TOURNOI TERMINÉ').setDescription(`Vainqueur : <@${winnerId}>\n**${t.game}** — GG !`)],
        });
      }

      // sub === 'match'
      const num = interaction.options.getInteger('numero');
      const winner = interaction.options.getUser('gagnant');
      const match = (t.bracket?.matches || []).find(m => m.num === num);
      if (!match) {
        return interaction.reply({ content: `Match #${num} introuvable — regarde le tableau du tournoi.`, flags: MessageFlags.Ephemeral });
      }
      if (match.winner) {
        return interaction.reply({ content: `Le match #${num} est déjà décidé.`, flags: MessageFlags.Ephemeral });
      }
      if (!match.a || !match.b) {
        return interaction.reply({ content: `Le match #${num} n'est pas encore complet (attente des matchs précédents).`, flags: MessageFlags.Ephemeral });
      }
      if (winner.id !== match.a && winner.id !== match.b) {
        return interaction.reply({ content: `<@${winner.id}> ne participe pas à ce match.`, flags: MessageFlags.Ephemeral });
      }

      match.winner = winner.id;
      _onMatchDone(t.bracket, match);
      const champion = t.bracket.champion;
      if (champion) t.status = 'termine';
      t.markModified('bracket');
      await t.save();

      // Met à jour le message du tournoi
      try {
        const channel = await client.channels.fetch(t.channelId).catch(() => null);
        const msg = t.messageId ? await channel?.messages.fetch(t.messageId).catch(() => null) : null;
        if (msg) await msg.edit({ embeds: [champion
          ? embedBuilder.base(0xF1C40F).setTitle(`🏆 TOURNOI TERMINÉ — ${t.game}`).setDescription(`Vainqueur : <@${champion}>`).setTimestamp()
          : progressEmbed(t)] }).catch(() => {});
      } catch {}

      if (champion) {
        await announceChampion(t, client);
        return interaction.reply({
          embeds: [embedBuilder.base(0xF1C40F).setTitle('🏆 TOURNOI TERMINÉ').setDescription(`<@${champion}> remporte **${t.game}** !`)],
        });
      }
      return interaction.reply({ content: `✅ Match #${num} : <@${winner.id}> avance.`, flags: MessageFlags.Ephemeral });
    }
  },

  async handleButton(interaction, client) {
    const [action, id] = interaction.customId.replace('tour_', '').split('_');
    const t = await Tournament.findById(id).catch(() => null);
    if (!t || t.status !== 'inscriptions') {
      return interaction.reply({ content: 'Tournoi introuvable ou déjà lancé.', flags: MessageFlags.Ephemeral });
    }
    const uid = interaction.user.id;

    if (action === 'join') {
      if (t.players.includes(uid)) return interaction.reply({ content: 'Tu es déjà inscrit.', flags: MessageFlags.Ephemeral });
      if (t.players.length >= t.maxPlayers) return interaction.reply({ content: 'Tournoi complet.', flags: MessageFlags.Ephemeral });
      t.players.push(uid); await t.save();
      return interaction.update({ embeds: [bracketEmbed(t)], components: interaction.message.components });
    }
    if (action === 'leave') {
      t.players = t.players.filter(p => p !== uid); await t.save();
      return interaction.update({ embeds: [bracketEmbed(t)], components: interaction.message.components });
    }
    if (action === 'start') {
      if (interaction.user.id !== t.organizerId && !interaction.member.permissions.has(PermissionFlagsBits.ManageEvents)) {
        return interaction.reply({ content: 'Seul l\'organisateur peut lancer.', flags: MessageFlags.Ephemeral });
      }
      if (t.players.length < 2) return interaction.reply({ content: 'Il faut au moins 2 participants.', flags: MessageFlags.Ephemeral });
      t.status = 'en_cours';
      t.bracket = buildBracket(t.players, t.format);
      await t.save();
      return interaction.update({
        embeds: [progressEmbed(t)],
        components: [],
      });
    }
  },
};

// Exposés pour tests internes
module.exports.buildBracket = buildBracket;
module.exports.progressEmbed = progressEmbed;
module.exports._onMatchDone = _onMatchDone;
module.exports._maybeAuto = _maybeAuto;
module.exports._startLosersBracket = _startLosersBracket;
module.exports.parseTournamentStart = parseTournamentStart;
