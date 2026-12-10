const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const UserRepository  = require('../../database/UserRepository');
const ClanRepository  = require('../../database/ClanRepository');
const VoiceTrackerService = require('../../services/VoiceTrackerService');
const Features        = require('../../services/ai/Features');
const embedBuilder    = require('../../utils/embedBuilder');
const logger          = require('../../utils/logger');
const { levelFromXP, xpForNextLevel, progressPercent } = require('../../utils/levelCalc');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('carte')
    .setDescription('🃏 Carte de joueur : niveau, coins, clan, duo vocal, saison')
    .addUserOption(o => o.setName('membre').setDescription('Le membre (défaut : toi)').setRequired(false))
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await Features.isEnabled('carte_joueur'))) {
      return interaction.reply({ content: 'La carte joueur n\'est pas activée (`/config ia carte_joueur true`).', flags: MessageFlags.Ephemeral });
    }
    try { await interaction.deferReply(); } catch { return; }

    const target = interaction.options.getUser('membre') || interaction.user;
    try {
      const [user, clan] = await Promise.all([
        UserRepository.findOrCreate(target.id, target.username).catch(() => null),
        ClanRepository?.findByMember?.(target.id).catch(() => null),
      ]);
      if (!user) return interaction.editReply({ content: 'Profil introuvable.' });

      // Duo vocal préféré — uniquement si le suivi est actif pour la cible
      let duoLine = '🔇 Suivi vocal désactivé ou aucune donnée';
      try {
        const vt = await VoiceTrackerService.getVoiceInfo('duos',
          { userId: target.id, limit: 1 },
          { guild: interaction.guild, discordId: interaction.user.id, member: interaction.member }
        );
        duoLine = vt && !vt.includes('pas de duo') ? String(vt).split('\n')[0] : 'Aucun duo enregistré';
      } catch {}

      const level = levelFromXP(user.xp ?? 0);
      const xpCur = user.xp ?? 0;
      const nextXP = xpForNextLevel(level);

      const embed = embedBuilder.base(0x9B59B6)
        .setTitle(`🃏 ${target.username}`)
        .setThumbnail(target.displayAvatarURL())
        .addFields(
          { name: 'Niveau', value: `**${level}** (${progressPercent(xpCur)}% vers ${nextXP} XP)`, inline: true },
          { name: 'Coins', value: `🪙 **${user.coins ?? 0}**`, inline: true },
          { name: 'Réputation', value: `⭐ **${user.reputation ?? 0}**`, inline: true },
          { name: 'Clan', value: clan?.name ? `⚔️ ${clan.name}` : 'Aucun', inline: true },
          { name: 'Série daily', value: `🔥 ${user.dailyStreak ?? 0} jour(s)`, inline: true },
          { name: 'Duo vocal', value: duoLine.slice(0, 100), inline: false },
        )
        .setFooter({ text: 'Nexus · Carte de joueur' })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    } catch (e) {
      logger.error(`[/carte] ${e.message}`);
      return interaction.editReply({ content: 'Erreur lors de la génération de la carte.' });
    }
  },
};
