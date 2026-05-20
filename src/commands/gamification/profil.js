const { SlashCommandBuilder } = require('discord.js');
const UserRepository    = require('../../database/UserRepository');
const GameRepository    = require('../../database/GameRepository');
const BadgeRepository   = require('../../database/BadgeRepository');
const ClanRepository    = require('../../database/ClanRepository');
const AniListRepository = require('../../database/AniListRepository');
const SeasonRepository  = require('../../database/SeasonRepository');
const embedBuilder      = require('../../utils/embedBuilder');
const { levelFromXP, xpForNextLevel, progressPercent, progressBar: calcBar } = require('../../utils/levelCalc');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('profil')
    .setDescription('Affiche le profil gaming d\'un membre')
    .addUserOption(opt =>
      opt.setName('utilisateur')
        .setDescription('Membre à afficher (toi par défaut)')
        .setRequired(false)
    ),

  async execute(interaction) {
    const targetUser = interaction.options.getUser('utilisateur') ?? interaction.user;
    
    // On deferReply immédiatement pour éviter le timeout
    try { try { await interaction.deferReply(); } catch { return; } } catch { return; } // BUG FIX: defer silencieux → InteractionNotReplied

    try {
      // Récupération du membre pour avoir le displayName du serveur
      const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
      const nameToDisplay = targetMember?.displayName || targetUser.displayName || targetUser.username;

      // Optimisation : On lance toutes les requêtes DB en parallèle
      const [dbUser, gameStats, badges, clan, aniEntry, season] = await Promise.all([
        UserRepository.findOrCreate(targetUser.id, nameToDisplay),
        GameRepository.getUserGameStats(targetUser.id),
        BadgeRepository.getUserBadges(targetUser.id),
        ClanRepository.findByMember(targetUser.id),
        AniListRepository.findByDiscordId(targetUser.id).catch(() => null),
        SeasonRepository.getCurrentSeason(),
      ]);

      // Rang de saison (on limite la recherche pour la performance)
      const allSeason = await SeasonRepository.getLeaderboard(season, 100);
      const seasonRank = allSeason.findIndex(s => s.discordId === targetUser.id) + 1;

      const level  = levelFromXP(dbUser.xp || 0);
      const nextXP = xpForNextLevel(level);
      const xp     = dbUser.xp || 0;
      // BUG FIX: (xp / nextXP) ignorait l'XP déjà acquis au niveau courant → barre toujours trop pleine
      // progressPercent() calcule la progression réelle intra-niveau
      const xpPct  = progressPercent(xp);
      const xpBar  = calcBar(xpPct, 10);

      // Utilisation du nouveau style d'embed
      const embed = embedBuilder.base(embedBuilder.COLORS.xp)
        .setAuthor({ name: `Profil de ${nameToDisplay}`, iconURL: targetUser.displayAvatarURL({ size: 64 }) })
        .setThumbnail(targetUser.displayAvatarURL({ size: 128 }))
        .setTitle(`Profil de ${nameToDisplay}`)
        .addFields(
          {
            name: '📊 Progression',
            value: [
              `**Niveau ${level}** — ${xp.toLocaleString()} / ${nextXP.toLocaleString()} XP`,
              `\`[${xpBar}]\` ${xpPct}%`,
            ].join('\n'),
            inline: false,
          },
          { name: '🪙 Coins',        value: `**${(dbUser.coins ?? 0).toLocaleString()}**`,               inline: true },
          { name: '⭐ Réputation',   value: `**${dbUser.reputation ?? 0}**`,                             inline: true },
          { name: '🔥 Streak daily', value: `**${dbUser.dailyStreak ?? 0}j**`,                           inline: true },
        );

      // Saison
      if (seasonRank > 0) {
        embed.addFields({ name: `🏆 Saison ${season}`, value: `Rang **#${seasonRank}** — ${(allSeason[seasonRank - 1]?.xp ?? 0).toLocaleString()} XP`, inline: true });
      }

      // Clan
      if (clan) {
        embed.addFields({ name: '🏴 Clan', value: `**[${clan.tag}] ${clan.name}**${clan.ownerId === targetUser.id ? ' 👑' : ''}`, inline: true });
      }

      // AniList
      if (aniEntry) {
        embed.addFields({ name: '🎌 AniList', value: `[${aniEntry.anilistUsername}](https://anilist.co/user/${aniEntry.anilistUsername})`, inline: true });
      }

      // Badges
      if (badges.length) {
        const catalog = BadgeRepository.getCatalogFull();
        const badgeStr = badges.slice(0, 10).map(b => catalog[b.badgeKey]?.emoji ?? '🏅').join(' ');
        embed.addFields({ name: `🎖 Badges (${badges.length})`, value: badgeStr, inline: false });
      }

      // Top 3 jeux
      const topGames = Object.entries(gameStats)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      if (topGames.length) {
        const gamesStr = topGames.map(([name, secs]) => {
          const h = Math.floor(secs / 3600);
          const m = Math.floor((secs % 3600) / 60);
          return `🎮 **${name}** — ${h}h${m}m`;
        }).join('\n');
        embed.addFields({ name: '🕹️ Jeux', value: gamesStr, inline: false });
      }

      embed.setFooter({ text: `Nexus · Profil gaming · Saison ${season}` }).setTimestamp();
      
      await interaction.editReply({ embeds: [embed] }).catch(() => {});
    } catch (err) {
      console.error('[Profil] Erreur:', err);
      await interaction.editReply({ content: 'Une erreur est survenue lors de l\'affichage du profil.' }).catch(() => {});
    }
  },
};
