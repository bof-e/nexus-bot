const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const XPService = require('../../services/XPService');
const MissionRepository = require('../../database/MissionRepository');
const embedBuilder = require('../../utils/embedBuilder');
const AIService = require('../../services/AIService');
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
    .setDescription('Lance un quiz avec choix de catégories !')
    .addIntegerOption(option =>
      option.setName('nombre')
        .setDescription('Nombre de questions à enchaîner (1-10)')
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(10)
    )
    .addBooleanOption(option =>
      option.setName('hard')
        .setDescription('Mode hard : questions difficiles uniquement (sans choix de catégorie)')
        .setRequired(false)
    ),

  async execute(interaction) {
    const numQuestions = interaction.options.getInteger('nombre') || 1;
    const isHardMode = interaction.options.getBoolean('hard') || false;
    
    let filteredQuestions = [];
    let selectedCats = [];

    if (isHardMode) {
      // Mode hard : questions difficiles uniquement (Hard, Legendary, Mythic)
      filteredQuestions = QUESTIONS.filter(q => 
        q.difficulty === 'Hard' || q.rarity === 'Legendary' || q.rarity === 'Mythic'
      );
      selectedCats = [...new Set(filteredQuestions.map(q => q.category))];
      
      if (filteredQuestions.length === 0) {
        return interaction.reply({ 
          embeds: [embedBuilder.error('Quiz', 'Aucune question difficile disponible.')],
          flags: MessageFlags.Ephemeral 
        }).catch(() => {});
      }

      const initialEmbed = embedBuilder.base(embedBuilder.COLORS.gaming)
        .setTitle('🔥 Mode Hard Activé !')
        .setDescription(`**${numQuestions} question${numQuestions > 1 ? 's' : ''}** difficiles vont s'enchaîner.\n\nCatégories : ${selectedCats.join(', ')}`);

      await interaction.reply({ embeds: [initialEmbed] }).catch(() => {});
    } else {
      // Mode normal : sélection de catégories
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
        .setDescription(`Quelles catégories veux-tu jouer aujourd'hui ?\n\n**${numQuestions} question${numQuestions > 1 ? 's' : ''}** vont s'enchaîner.`);

      const response = await interaction.reply({
        embeds: [initialEmbed],
        components: [row],
        fetchReply: true
      }).catch(err => console.error('[Quiz] Erreur reply initial:', err));

      if (!response) return;

      const collectorFilter = i => i.user.id === interaction.user.id;
      try {
        const confirmation = await response.awaitMessageComponent({ filter: collectorFilter, time: 30000 });
        selectedCats = confirmation.values;
        filteredQuestions = QUESTIONS.filter(q => selectedCats.includes(q.category));
        
        await confirmation.update({ 
          content: `🎮 **Quiz lancé !**\n${numQuestions} question${numQuestions > 1 ? 's' : ''} à venir dans les catégories : ${selectedCats.join(', ')}`,
          embeds: [], 
          components: [] 
        }).catch(() => {});
      } catch (e) {
        await interaction.editReply({ content: 'Temps écoulé ou erreur de sélection.', components: [], embeds: [] }).catch(() => {});
        return;
      }
    }

    // Mélanger les questions pour éviter les répétitions
    const shuffled = [...filteredQuestions].sort(() => Math.random() - 0.5);
    const questionsToAsk = shuffled.slice(0, Math.min(numQuestions, shuffled.length));

    let totalXP = 0;
    let correctCount = 0;

    for (let i = 0; i < questionsToAsk.length; i++) {
      const question = questionsToAsk[i];
      const questionNum = i + 1;
      const timeoutSec = question.timeLimit || 30;
      const rarityColor = RARITY_COLORS[question.rarity] || embedBuilder.COLORS.gaming;
      const isMultipleChoice = question.type === 'multiple_choice';

      const quizEmbed = embedBuilder.quiz(question, rarityColor, timeoutSec)
        .setTitle(`🧠 Question ${questionNum}/${questionsToAsk.length} : ${question.category} [${question.rarity}]`);

      if (question.rarity === 'Mythic' || question.rarity === 'Legendary') {
        quizEmbed.setThumbnail('https://i.giphy.com/media/v1.Y2lkPTc5MGI3NjExNHJqZndqZndqZndqZndqZndqZndqZndqZndqZndqZndqZndqJmVwPXYxX2ludGVybmFsX2dpZl9ieV9pZCZjdD1n/3o7TKMGpxU8P3W5pW8/giphy.gif');
      }

      // Pour les questions à choix multiple, ajouter les options dans la description
      if (isMultipleChoice && question.options) {
        const optionsText = question.options.join('\n');
        quizEmbed.setDescription(`${quizEmbed.data.description}\n\n**Options :**\n${optionsText}`);
      }

      let components = [];
      if (isMultipleChoice && question.options) {
        const buttonRow = new ActionRowBuilder();
        question.options.forEach((opt, idx) => {
          const label = opt.substring(0, 80); // Limiter à 80 caractères
          buttonRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`quiz_option_${idx}`)
              .setLabel(label)
              .setStyle(ButtonStyle.Primary)
          );
        });
        components.push(buttonRow);
      }

      const questionMsg = await interaction.followUp({
        embeds: [quizEmbed],
        components: components.length > 0 ? components : undefined,
      }).catch(() => {});

      if (!questionMsg) continue;

      let answered = false;

      if (isMultipleChoice) {
        // Pour les questions à choix multiple, utiliser un collector de boutons
        const buttonFilter = i => i.user.id === interaction.user.id && i.customId.startsWith('quiz_option_');
        try {
          const buttonInteraction = await questionMsg.awaitMessageComponent({ filter: buttonFilter, time: timeoutSec * 1000 });
          const selectedIdx = parseInt(buttonInteraction.customId.split('_')[2]);
          const selectedAnswer = question.options[selectedIdx];
          
          const isCorrect = selectedAnswer === question.answer || selectedAnswer.startsWith(question.answer.substring(0, 2));
          
          answered = true;
          
          if (isCorrect) {
            const nameToUse = buttonInteraction.member?.displayName || buttonInteraction.user.displayName || buttonInteraction.user.username;
            totalXP += question.xp;
            correctCount++;

            await MissionRepository.progress(buttonInteraction.user.id, 'quiz_answered').catch(() => {});
            await XPService.addXP(buttonInteraction.user.id, nameToUse, question.xp, interaction.guild).catch(() => {});
            
            await buttonInteraction.update({
              embeds: [embedBuilder.success(
                'Bonne réponse !',
                `🎉 **${nameToUse}** a trouvé !\nLa réponse était **${question.answer}**.\n\n✨ **+${question.xp} XP**`
              )],
              components: []
            }).catch(() => {});
          } else {
            await buttonInteraction.update({
              embeds: [embedBuilder.error(
                'Mauvaise réponse !',
                `❌ La réponse était **${question.answer}**.`
              )],
              components: []
            }).catch(() => {});
          }
        } catch (e) {
          await interaction.followUp({
            embeds: [embedBuilder.error(
              'Temps écoulé !',
              `⏰ Personne n'a répondu. La réponse était **${question.answer}**.`
            )],
          }).catch(() => {});
        }
      } else {
        // Pour les questions classiques, utiliser le collector de messages
        const msgCollector = interaction.channel.createMessageCollector({
          filter: m => !m.author.bot,
          time: timeoutSec * 1000,
        });
        
        msgCollector.on('collect', async (msg) => {
          if (answered) return;
          
          // Validation flexible avec IA
          const isCorrect = await this.validateAnswerWithAI(msg.content, question.answer, question.category, interaction.channel.id);
          
          if (isCorrect) {
            answered = true;
            msgCollector.stop('answered');

            const nameToUse = msg.member?.displayName || msg.author.displayName || msg.author.username;
            totalXP += question.xp;
            correctCount++;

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

        await new Promise(resolve => {
          msgCollector.on('end', async (_, reason) => {
            if (reason === 'answered') {
              resolve();
              return;
            }
            await interaction.followUp({
              embeds: [embedBuilder.error(
                'Temps écoulé !',
                `⏰ Personne n'a trouvé. La réponse était **${question.answer}**.`
              )],
            }).catch(() => {});
            resolve();
          });
        });
      }

      // Pause entre les questions pour laisser le temps de respirer
      if (i < questionsToAsk.length - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }

    // Récapitulatif final
    if (questionsToAsk.length > 1) {
      await interaction.followUp({
        embeds: [embedBuilder.base(embedBuilder.COLORS.gaming)
          .setTitle('🏆 Quiz terminé !')
          .setDescription(`**Résultats :**\n📊 ${correctCount}/${questionsToAsk.length} bonnes réponses\n✨ **+${totalXP} XP** au total`)
          .setFooter({ text: 'Nexus Quiz' })]
      }).catch(() => {});
    }
  },

  // Validation flexible des réponses avec IA
  async validateAnswerWithAI(userAnswer, correctAnswer, category, channelId) {
    // Normalisation basique d'abord (fallback rapide)
    const normalize = s => s.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, '');
    const basicMatch = normalize(userAnswer).includes(normalize(correctAnswer));
    if (basicMatch) return true;

    // Si l'IA n'est pas disponible, retourner le résultat basique
    if (!AIService.enabled) return basicMatch;

    try {
      const prompt = `Tu es un juge de quiz gaming. Ta tâche : déterminer si la réponse de l'utilisateur est correcte.

Question catégorie : ${category}
Réponse attendue : "${correctAnswer}"
Réponse de l'utilisateur : "${userAnswer}"

Règles :
- Accepte les réponses dans différentes langues (anglais, français, etc.)
- Accepte les variantes syntaxiques proches (ex: "Venti" = "le barde Venti" = "Venti de Mondstadt")
- Accepte les fautes d'orthographe mineures
- Sois flexible mais précis - ne valide pas une réponse complètement fausse

Réponds UNIQUEMENT par "true" si correct, ou "false" si incorrect. Pas d'autre texte.`;

      const response = await AIService.respond(channelId || 'quiz', prompt, {});
      
      if (response && response.toLowerCase().includes('true')) {
        return true;
      }
    } catch (err) {
      console.error('[Quiz] Erreur validation IA:', err);
    }

    return basicMatch;
  },
};
