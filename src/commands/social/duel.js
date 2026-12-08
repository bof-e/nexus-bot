const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');

const CHOICES = ['🪨 Pierre', '📄 Feuille', '✂️ Ciseaux'];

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

    const DuelService = require('../../services/DuelService');
    const r = await DuelService.finish(interaction.guild, challenger, target, cChoice, tChoice);
    await interaction.editReply({
      content: r.content,
      embeds: r.embed ? [r.embed] : [],
    });
  },
};
