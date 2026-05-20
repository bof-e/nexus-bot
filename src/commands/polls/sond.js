const { SlashCommandBuilder } = require('discord.js');
const PollRepository   = require('../../database/PollRepository');
const XPService        = require('../../services/XPService');
const BadgeRepository  = require('../../database/BadgeRepository');
const UserRepository   = require('../../database/UserRepository');
const embedBuilder     = require('../../utils/embedBuilder');
const config           = require('../../../config');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sond')
    .setDescription('Lance un sondage dans ce salon')
    .addStringOption(opt =>
      opt.setName('question')
        .setDescription('La question du sondage')
        .setRequired(true)
        .setMaxLength(256)
    )
    .addStringOption(opt => opt.setName('option1').setDescription('Option 1').setRequired(true).setMaxLength(100))
    .addStringOption(opt => opt.setName('option2').setDescription('Option 2').setRequired(true).setMaxLength(100))
    .addStringOption(opt => opt.setName('option3').setDescription('Option 3').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option4').setDescription('Option 4').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option5').setDescription('Option 5').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option6').setDescription('Option 6').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option7').setDescription('Option 7').setRequired(false).setMaxLength(100))
    .addStringOption(opt => opt.setName('option8').setDescription('Option 8').setRequired(false).setMaxLength(100))
    .addIntegerOption(opt =>
      opt.setName('duree')
        .setDescription('Durée en heures (défaut 24h, max 168h)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(168)
    )
    .addBooleanOption(opt =>
      opt.setName('multiple')
        .setDescription('Autoriser plusieurs choix ? (défaut : non — choix unique)')
        .setRequired(false)
    ),

  async execute(interaction) {
    const question  = interaction.options.getString('question');
    const dureeH    = Math.min(interaction.options.getInteger('duree') ?? 24, 168);
    const multiple  = interaction.options.getBoolean('multiple') ?? false;

    const options = [];
    for (let i = 1; i <= 8; i++) {
      const opt = interaction.options.getString(`option${i}`);
      if (opt) options.push(opt);
    }

    const endTime   = Date.now() + dureeH * 3600_000;
    const timeLabel = `Expire dans ${dureeH}h — <t:${Math.floor(endTime / 1000)}:R>`;

    const embed = embedBuilder.poll(question, options, timeLabel, multiple);
    await interaction.reply({ embeds: [embed] });

    const reply = await interaction.fetchReply();

    // Ajouter les réactions numérotées
    for (let i = 0; i < options.length; i++) {
      await reply.react(embedBuilder.numberEmoji(i)).catch(() => {});
    }

    // Sauvegarder en DB avec le flag multiple
    await PollRepository.save(reply.id, interaction.channelId, question, options, endTime, multiple);

    // XP pour le créateur du sondage
    await XPService.addXP(
      interaction.user.id,
      interaction.user.username,
      config.xp.voteInPoll,
      interaction.guild
    );

    // ── Collecteur de votes ──────────────────────────────────────────
    const collector = reply.createReactionCollector({
      time: dureeH * 3600_000,
      filter: (reaction, user) => !user.bot,
    });

    // xpAwarded : Set des users ayant déjà reçu leur XP (toujours une fois quel que soit le mode)
    const xpAwarded = new Set();

    collector.on('collect', async (reaction, user) => {
      // Vérifier que la réaction est bien une des options du sondage
      const idx = options.findIndex((_, i) => embedBuilder.numberEmoji(i) === reaction.emoji.name);
      if (idx === -1) return;

      // Mode choix unique : retirer les autres réactions de cet utilisateur
      if (!multiple) {
        for (let i = 0; i < options.length; i++) {
          if (i === idx) continue;
          const emoji = embedBuilder.numberEmoji(i);
          const otherReaction = reply.reactions.cache.find(r => r.emoji.name === emoji);
          if (otherReaction?.users.cache.has(user.id)) {
            await otherReaction.users.remove(user.id).catch(() => {});
          }
        }
      }

      // XP accordé une seule fois par utilisateur, quel que soit le mode
      if (xpAwarded.has(user.id)) return;
      xpAwarded.add(user.id);

      await UserRepository.findOrCreate(user.id, user.username);
      await XPService.addXP(user.id, user.username, config.xp.voteInPoll, interaction.guild);

      const dbUser    = await UserRepository.incrementVoteCount(user.id);
      const voteCount = dbUser?.voteCount || 0;
      if (voteCount >= 10) await BadgeRepository.award(user.id, 'voter');
      if (voteCount >= 50) await BadgeRepository.award(user.id, 'democrat');
    });
  },
};
