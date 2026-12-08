const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const XPService = require('../../services/XPService');
const MissionRepository = require('../../database/MissionRepository');
const embedBuilder = require('../../utils/embedBuilder');
const LLMService = require('../../services/ai/LLMService');
const { QUIZ_JUDGE_PROMPT } = require('../../services/ai/prompts');
const logger = require('../../utils/logger');
const fs = require('fs');
const path = require('path');
const Setting = require('../../database/models/Setting');

const quizDataPath = path.join(__dirname, '../../database/quizData.json');

let QUESTIONS = [];
try {
  QUESTIONS = JSON.parse(fs.readFileSync(quizDataPath, 'utf8'));
} catch (err) {
  logger.error('[Quiz] Erreur chargement quizData.json:', err);
}

// Historique des questions répondues — persisté en base (Setting), plus de fichier local.
let QUIZ_HISTORY = {};
let _historyLoaded = false;

async function ensureHistoryLoaded() {
  if (_historyLoaded) return;
  _historyLoaded = true;
  try {
    const doc = await Setting.findOne({ key: 'quiz_history' }).lean();
    if (doc?.value) QUIZ_HISTORY = JSON.parse(doc.value);
  } catch (err) {
    logger.warn('[Quiz] Historique illisible : ' + err.message);
  }
}

function saveQuizHistory() {
  Setting.findOneAndUpdate(
    { key: 'quiz_history' },
    { value: JSON.stringify(QUIZ_HISTORY) },
    { upsert: true }
  ).catch(err => logger.warn('[Quiz] Sauvegarde historique : ' + err.message));
}

// Obtenir les questions déjà répondues par un utilisateur
async function getAnsweredQuestions(userId) {
  await ensureHistoryLoaded();
  return QUIZ_HISTORY[userId] || [];
}

// Marquer une question comme répondue par un utilisateur
async function markQuestionAsAnswered(userId, questionIndex) {
  await ensureHistoryLoaded();
  if (!QUIZ_HISTORY[userId]) {
    QUIZ_HISTORY[userId] = [];
  }
  if (!QUIZ_HISTORY[userId].includes(questionIndex)) {
    QUIZ_HISTORY[userId].push(questionIndex);
    saveQuizHistory();
  }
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
    let selectedDifficulties = [];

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
      // Mode normal : sélection de catégories ET difficultés
      const categories = [...new Set(QUESTIONS.map(q => q.category))].sort().slice(0, 25);
      const difficulties = [...new Set(QUESTIONS.map(q => q.difficulty).filter(d => d))].sort();

      if (categories.length === 0) {
        return interaction.reply({ 
          embeds: [embedBuilder.error('Quiz', 'Aucune question disponible.')],
          flags: MessageFlags.Ephemeral 
        }).catch(() => {});
      }

      const categorySelect = new StringSelectMenuBuilder()
        .setCustomId('quiz_category')
        .setPlaceholder('Choisis tes catégories...')
        .setMinValues(1)
        .setMaxValues(Math.min(categories.length, 5))
        .addOptions(categories.map(c => ({ label: c, value: c })));

      const difficultySelect = new StringSelectMenuBuilder()
        .setCustomId('quiz_difficulty')
        .setPlaceholder('Choisis la difficulté (optionnel)')
        .setMinValues(0)
        .setMaxValues(difficulties.length)
        .addOptions(difficulties.map(d => ({ label: d, value: d })));

      const row1 = new ActionRowBuilder().addComponents(categorySelect);
      const row2 = new ActionRowBuilder().addComponents(difficultySelect);

      const initialEmbed = embedBuilder.base(embedBuilder.COLORS.gaming)
        .setTitle('🧠 Sélection du Quiz')
        .setDescription(`Quelles catégories et difficultés veux-tu jouer ?\n\n**${numQuestions} question${numQuestions > 1 ? 's' : ''}** vont s'enchaîner.`);

      const response = await interaction.reply({
        embeds: [initialEmbed],
        components: [row1, row2],
        fetchReply: true
      }).catch(err => logger.error('[Quiz] Erreur reply initial:', err));

      if (!response) return;

      const collectorFilter = i => i.user.id === interaction.user.id;
      try {
        const categoryConfirmation = await response.awaitMessageComponent({ filter: collectorFilter, time: 30000 });
        selectedCats = categoryConfirmation.values;
        
        // Attendre la sélection de difficulté
        const difficultyConfirmation = await response.awaitMessageComponent({ 
          filter: i => i.user.id === interaction.user.id && i.customId === 'quiz_difficulty',
          time: 30000 
        });
        selectedDifficulties = difficultyConfirmation.values;
        
        // Filtrer par catégories
        filteredQuestions = QUESTIONS.filter(q => selectedCats.includes(q.category));
        
        // Filtrer par difficultés si sélectionnées
        if (selectedDifficulties.length > 0) {
          filteredQuestions = filteredQuestions.filter(q => selectedDifficulties.includes(q.difficulty));
        }
        
        await difficultyConfirmation.update({ 
          content: `🎮 **Quiz lancé !**\n${numQuestions} question${numQuestions > 1 ? 's' : ''} à venir.\nCatégories : ${selectedCats.join(', ')}${selectedDifficulties.length > 0 ? `\nDifficultés : ${selectedDifficulties.join(', ')}` : ''}`,
          embeds: [], 
          components: [] 
        }).catch(() => {});
      } catch (e) {
        await interaction.editReply({ content: 'Temps écoulé ou erreur de sélection.', components: [], embeds: [] }).catch(() => {});
        return;
      }
    }

    // Mélanger les questions pour éviter les répétitions et exclure celles déjà répondues
    const answeredQuestions = await getAnsweredQuestions(interaction.user.id);
    const availableQuestions = filteredQuestions.filter((q, index) => {
      const globalIndex = QUESTIONS.indexOf(q);
      return !answeredQuestions.includes(globalIndex);
    });
    
    // Si pas assez de questions disponibles, utiliser toutes les questions filtrées
    const questionsPool = availableQuestions.length >= numQuestions ? availableQuestions : filteredQuestions;
    const shuffled = [...questionsPool].sort(() => Math.random() - 0.5);
    const questionsToAsk = shuffled.slice(0, Math.min(numQuestions, shuffled.length));

    let totalXP = 0;
    let correctCount = 0;
    const scores = new Map(); // discordId -> XP de bonnes réponses (rivalités)

    for (let i = 0; i < questionsToAsk.length; i++) {
      const question = questionsToAsk[i];
      const questionNum = i + 1;
      const timeoutSec = question.timeLimit || 30;
      const rarityColor = RARITY_COLORS[question.rarity] || embedBuilder.COLORS.gaming;
      const isMultipleChoice = question.type === 'multiple_choice';
      
      // Marquer la question comme répondue
      const globalIndex = QUESTIONS.indexOf(question);
      if (globalIndex !== -1) {
        await markQuestionAsAnswered(interaction.user.id, globalIndex);
      }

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
            scores.set(buttonInteraction.user.id, (scores.get(buttonInteraction.user.id) || 0) + question.xp);

            await XPService.progressMission(buttonInteraction.user.id, nameToUse, 'quiz_answered', 1, interaction.guild).catch(() => {});
            try { require('../../services/NexusBus').publish('quiz.answered', { guildId: interaction.guild?.id || null, actors: [buttonInteraction.user.id], data: { xp: question.xp } }); } catch {}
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
          const isCorrect = await this.validateAnswerWithAI(msg.content, question.answer, question.category);
          
          if (isCorrect) {
            answered = true;
            msgCollector.stop('answered');

            const nameToUse = msg.member?.displayName || msg.author.displayName || msg.author.username;
            totalXP += question.xp;
            correctCount++;
            scores.set(msg.author.id, (scores.get(msg.author.id) || 0) + question.xp);

            await XPService.progressMission(msg.author.id, nameToUse, 'quiz_answered', 1, interaction.guild).catch(() => {});
            try { require('../../services/NexusBus').publish('quiz.answered', { guildId: interaction.guild?.id || null, actors: [msg.author.id], data: { xp: question.xp } }); } catch {}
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

    // Rivalités automatiques : les deux meilleurs joueurs du quiz s'affrontent
    try {
      const Features = require('../../services/ai/Features');
      if (interaction.guild && scores.size >= 2 && await Features.isEnabled('rivalites')) {
        const top = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
        const winnerId = top[0][1] > top[1][1] ? top[0][0] : null; // ex æquo = pas de vainqueur
        await require('../../services/RivalryService')
          .recordMatch(interaction.guild.id, top[0][0], top[1][0], winnerId, 'quiz')
          .catch(() => null);
      }
    } catch {}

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
  async validateAnswerWithAI(userAnswer, correctAnswer, category) {
    // Normalisation basique d'abord (fallback rapide)
    const normalize = s => s.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, '');
    const basicMatch = normalize(userAnswer).includes(normalize(correctAnswer));
    if (basicMatch) return true;

    // Si l'IA n'est pas disponible, retourner le résultat basique
    if (!LLMService.enabled) return basicMatch;

    try {
      const result = await LLMService.generateJSON({
        prompt: QUIZ_JUDGE_PROMPT(userAnswer, correctAnswer, category),
        schemaHint: '{ "correct": true | false }',
        tier: 'chat',
      });

      if (result && typeof result.correct === 'boolean') {
        return result.correct;
      }
    } catch (err) {
      logger.warn('[Quiz] Erreur validation IA: ' + err.message);
    }

    return basicMatch;
  },
};
