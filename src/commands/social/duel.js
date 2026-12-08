const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const XPService = require('../../services/XPService');
const BadgeRepository = require('../../database/BadgeRepository');
const UserRepository = require('../../database/UserRepository'); // BUG FIX: import manquant pour incrementDuelWins
const embedBuilder = require('../../utils/embedBuilder');
const randomResponses    = require('../../utils/randomResponses');
const MissionRepository    = require('../../database/MissionRepository');
const ShadowBadgeService   = require('../../services/ShadowBadgeService');
const config = require('../../../config');

const CHOICES = ['🪨 Pierre', '📄 Feuille', '✂️ Ciseaux'];
const WINS = { 0: 2, 1: 0, 2: 1 }; // index qui bat qui : Pierre bat Ciseaux, etc.

module.exports = {
  data: new SlashCommandBuilder()
    .setName('duel')
    .setDescription('Défie un membre en pierre-feuille-ciseaux !')
    .addUserOption(opt =>
      opt.setName('adversaire')
        .setDescription('Le membre à défier')
        .setRequired(true)
    ),

  async execute(interaction) {
    const challenger = interaction.user;
    const target = interaction.options.getUser('adversaire');

    if (target.id === challenger.id) {
      return interaction.reply({ embeds: [embedBuilder.error('Duel', 'Tu ne peux pas te défier toi-même.')], flags: MessageFlags.Ephemeral });
    }
    if (target.bot) {
      return interaction.reply({ embeds: [embedBuilder.error('Duel', 'Tu ne peux pas défier un bot.')], flags: MessageFlags.Ephemeral });
    }

    const embed = embedBuilder.duelChallenge(challenger, target);
    const acceptRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`duel_accept_${target.id}`)
        .setLabel('Accepter le défi ⚔️')
        .setStyle(ButtonStyle.Success)
    );

    const msg = await interaction.reply({ embeds: [embed], components: [acceptRow], fetchReply: true });

    // Attente de l'acceptation par la cible
    const acceptFilter = i => i.customId === `duel_accept_${target.id}` && i.user.id === target.id;
    try {
      const confirmation = await msg.awaitMessageComponent({ filter: acceptFilter, time: 30000 });
      await confirmation.deferUpdate();
    } catch {
      return interaction.editReply({
        embeds: [embedBuilder.error('Duel annulé', `<@${target.id}> n'a pas accepté le défi dans les 30 secondes.`)],
        components: [],
      });
    }

    // Phase de choix via boutons éphémères
    const getChoiceButtons = () => new ActionRowBuilder().addComponents(
      CHOICES.map((label, i) =>
        new ButtonBuilder().setCustomId(`duel_choice_${i}`).setLabel(label).setStyle(ButtonStyle.Primary)
      )
    );

    await interaction.editReply({
      content: `⚔️ Duel en cours ! <@${challenger.id}> et <@${target.id}> choisissent...`,
      embeds: [],
      components: [],
    });

    // Demander le choix à chacun en DM ou ephemeral
    const getChoice = async (user) => {
      try {
        const dm = await user.send({
          content: `⚔️ **Duel contre ${user.id === challenger.id ? target.username : challenger.username}** — Choisis !`,
          components: [getChoiceButtons()],
        });

        const collected = await dm.awaitMessageComponent({
          filter: i => i.user.id === user.id && i.customId.startsWith('duel_choice_'),
          time: 20000,
        });
        await collected.update({ content: `✅ Choix enregistré !`, components: [] });
        return parseInt(collected.customId.split('_')[2]);
      } catch {
        return Math.floor(Math.random() * 3); // aléatoire si timeout/DM bloqués
      }
    };

    const [cChoice, tChoice] = await Promise.all([
      getChoice(challenger),
      getChoice(target),
    ]);

    let winner, loser;
    let resultText;

    if (cChoice === tChoice) {
      resultText = `🤝 Égalité ! Les deux joueurs ont choisi **${CHOICES[cChoice]}**. Personne ne gagne d'XP.`;
    } else if (WINS[cChoice] === tChoice) {
      winner = challenger;
      loser = target;
    } else {
      winner = target;
      loser = challenger;
    }

    try {
      require('../../services/NexusBus').publish('duel.finished', {
        guildId: interaction.guild?.id || null,
        actors: [challenger.id, target.id],
        data: { winnerId: winner?.id || null, draw: !winner },
      });
    } catch {}

    // Rivalités automatiques : le duel alimente l'historique des confrontations
    // et peut déclencher un trash-talk personnalisé (opt-out respecté).
    let rivalryHype = '';
    try {
      const Features = require('../../services/ai/Features');
      if (interaction.guild && await Features.isEnabled('rivalites')) {
        const RivalryService = require('../../services/RivalryService');
        await RivalryService.recordMatch(interaction.guild.id, challenger.id, target.id, winner?.id || null, 'duel').catch(() => null);
        if (winner) {
          rivalryHype = await RivalryService.trashTalk(interaction.guild.id, winner.id, loser.id).catch(() => null) || '';
        }
      }
    } catch {}

    // Toujours incrémenter duel_played (égalité ou pas)
    if (!winner) {
      await XPService.progressMission(challenger.id, challenger.username, 'duel_played', 1, interaction.guild).catch(() => {});
      await XPService.progressMission(target.id, target.username, 'duel_played', 1, interaction.guild).catch(() => {});
    }
    if (winner) {
      const xp = config.xp.winDuel;
      await XPService.addXP(winner.id, winner.username, xp, interaction.guild);
      // XP de consolation pour le perdant (encourage la participation)
      await XPService.addXP(loser.id, loser.username, Math.floor(xp / 3), interaction.guild);

      // BUG FIX: badge fighter (1er duel) + champion (10 duels) correctement gérés
      // Win streak
      const streak = await UserRepository.recordDuelWin(winner.id);
      await UserRepository.resetDuelStreak(loser.id);
      await XPService.progressMission(winner.id, winner.username, 'duel_won', 1, interaction.guild).catch(() => {});

      // Badge spécial : 5 victoires consécutives
      if (streak >= 5) {
        await BadgeRepository.award(winner.id, 'undefeated');
      }
      await XPService.progressMission(winner.id, winner.username, 'duel_played', 1, interaction.guild).catch(() => {});
      await XPService.progressMission(loser.id, loser.username, 'duel_played', 1, interaction.guild).catch(() => {});
      await ShadowBadgeService.onDuelLoss(loser.id);
      await BadgeRepository.award(winner.id, 'fighter');
      const updatedWinner = await UserRepository.incrementDuelWins(winner.id);
      const duelWins = updatedWinner?.duelWins || 0;
      if (duelWins >= 10) await BadgeRepository.award(winner.id, 'champion');

      const resultEmbed = embedBuilder.duelResult(winner, loser, CHOICES[winner.id === challenger.id ? cChoice : tChoice], CHOICES[winner.id === challenger.id ? tChoice : cChoice], xp);
      const winText = (rivalryHype ? rivalryHype + '\n' : '') + (randomResponses.get('duelWin', null, { winner: winner.username, loser: loser.username, xp }) || '');
      await interaction.editReply({ content: winText, embeds: [resultEmbed] });
    } else {
      await interaction.editReply({ content: resultText, embeds: [] });
    }
  },
};
