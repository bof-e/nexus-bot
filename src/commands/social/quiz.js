const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const XPService = require('../../services/XPService');
const MissionRepository = require('../../database/MissionRepository');
const embedBuilder = require('../../utils/embedBuilder');
const fs = require('fs');
const path = require('path');

const quizDataPath = path.join(__dirname, '../../database/quizData.json');
let QUESTIONS = [];
try {
  QUESTIONS = JSON.parse(fs.readFileSync(quizDataPath, 'utf8'));
} catch (err) {
  console.error('[Quiz] Erreur chargement quizData.json:', err);
}

const RARITY_COLORS = {
  Common: 0x888780,
  Rare: 0x3498DB,
  Epic: 0x9B59B6,
  Legendary: 0xFF8000,
  Mythic: 0xFF0000
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('quiz')
    .setDescription('Lance un quiz avec choix de catégories !'),

  async execute(interaction) {
    const categories = [...new Set(QUESTIONS.map(q => q.category))].sort().slice(0, 25);

    if (categories.length === 0) {
      return interaction.reply({ 
        embeds: [embedBuilder.error('Quiz', 'Aucune question disponible.')],
        flags: MessageFlags.Ephemeral 
      }).catch(() => {});
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId('quiz_category')
      .setPlaceholder('Choisis tes catégories...')
      .setMinValues(1)
      .setMaxValues(Math.min(categories.length, 5))
      .addOptions(categories.map(c => ({ label: c, value: c })));

    const row = new ActionRowBuilder().addComponents(select);
    const initialEmbed = embedBuilder.base(embedBuilder.COLORS.gaming)
      .setTitle('🧠 Sélection du Quiz')
      .setDescription('Quelles catégories veux-tu jouer aujourd\'hui ?');

    const response = await interaction.reply({
      embeds: [initialEmbed],
      components: [row],
      fetchReply: true
    }).catch(err => console.error('[Quiz] Erreur reply initial:', err));

    if (!response) return;

    const collectorFilter = i => i.user.id === interaction.user.id;
    try {
      const confirmation = await response.awaitMessageComponent({ filter: collectorFilter, time: 30000 });
      const selectedCats = confirmation.values;
      
      const filteredQuestions = QUESTIONS.filter(q => selectedCats.includes(q.category));
      const question = filteredQuestions[Math.floor(Math.random() * filteredQuestions.length)];
      
      const timeoutSec = question.timeLimit || 30;
      const rarityColor = RARITY_COLORS[question.rarity] || embedBuilder.COLORS.gaming;

      const quizEmbed = embedBuilder.quiz(question, rarityColor, timeoutSec);

      if (question.rarity === 'Mythic' || question.rarity === 'Legendary') {
        quizEmbed.setThumbnail('https://i.giphy.com/media/v1.Y2lkPTc5MGI3NjExNHJqZndqZndqZndqZndqZndqZndqZndqZndqZndqZndqZndqZndqJmVwPXYxX2ludGVybmFsX2dpZl9ieV9pZCZjdD1n/3o7TKMGpxU8P3W5pW8/giphy.gif');
      }

      await confirmation.update({ content: null, embeds: [quizEmbed], components: [] }).catch(() => {});

      const msgCollector = interaction.channel.createMessageCollector({
        filter: m => !m.author.bot,
        time: timeoutSec * 1000,
      });

      // BUG FIX: correspondance stricte (===) → souvent fausse pour accents,
      // ponctuation ou réponses avec contexte (ex: "c'est Venti !").
      // Aligné sur la logique de quiz_flash : normalisation + inclusion.
      const normalizeAnswer = s =>
        s.toLowerCase().trim()
          .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9\s]/g, '');

      let answered = false;
      msgCollector.on('collect', async (msg) => {
        if (answered) return;
        const correct = normalizeAnswer(msg.content).includes(normalizeAnswer(question.answer));

        if (correct) {
          answered = true;
          msgCollector.stop('answered');

          const nameToUse = msg.member?.displayName || msg.author.displayName || msg.author.username;

          await MissionRepository.progress(msg.author.id, 'quiz_answered').catch(() => {});
          await XPService.addXP(msg.author.id, nameToUse, question.xp, interaction.guild).catch(() => {});
          
          await msg.reply({
            embeds: [embedBuilder.success(
              'Bonne réponse !',
              `🎉 **${nameToUse}** a trouvé !\nLa réponse était **${question.answer}**.\n\n✨ **+${question.xp} XP**`
            )],
          }).catch(() => {});
        }
      });

      msgCollector.on('end', async (_, reason) => {
        if (reason === 'answered') return;
        await interaction.followUp({
          embeds: [embedBuilder.error(
            'Temps écoulé !',
            `⏰ Personne n'a trouvé. La réponse était **${question.answer}**.`
          )],
        }).catch(() => {});
      });

    } catch (e) {
      await interaction.editReply({ content: 'Temps écoulé ou erreur de sélection.', components: [], embeds: [] }).catch(() => {});
    }
  },
};
