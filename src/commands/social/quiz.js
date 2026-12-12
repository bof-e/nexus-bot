const { SlashCommandBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const crypto = require('crypto');
const XPService = require('../../services/XPService');
const embedBuilder = require('../../utils/embedBuilder');
const LLMService = require('../../services/ai/LLMService');
const RateLimiter = require('../../services/ai/RateLimiter');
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

/** Clé stable indépendante de l'ordre de quizData.json. */
function questionKey(q) {
  return q?.id || crypto.createHash('sha1').update(String(q?.question || '')).digest('hex').slice(0, 12);
}

// Historique par utilisateur — un Setting dédié par membre (quiz_history_<userId>)
async function getAnsweredQuestions(userId) {
  try {
    const doc = await Setting.findOne({ key: `quiz_history_${userId}` }).lean();
    if (doc?.value) return JSON.parse(doc.value);
  } catch (err) {
    logger.warn('[Quiz] Historique illisible : ' + err.message);
  }
  return [];
}

async function markQuestionAsAnswered(userId, qKey) {
  try {
    const list = await getAnsweredQuestions(userId);
    if (list.includes(qKey)) return;
    list.push(qKey);
    const trimmed = list.slice(-500);
    await Setting.findOneAndUpdate(
      { key: `quiz_history_${userId}` },
      { value: JSON.stringify(trimmed) },
      { upsert: true }
    );
  } catch (err) {
    logger.warn('[Quiz] Sauvegarde historique : ' + err.message);
  }
}

const normalize = s => String(s || '')
  .toLowerCase()
  .trim()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function isStrictMatch(userAnswer, correctAnswer) {
  const u = normalize(userAnswer);
  const c = normalize(correctAnswer);
  if (!u || !c) return false;
  if (u === c) return true;
  if (c.length >= 4) {
    const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(u);
  }
  return false;
}

/** Filtre bon marché pour n'appeler le juge IA que sur des tentatives plausibles. */
function isPlausibleForAI(userAnswer, correctAnswer) {
  const u = normalize(userAnswer);
  const c = normalize(correctAnswer);
  if (u.length < 2 || u.length > 120) return false;
  const uWords = u.split(' ').filter(Boolean);
  const cWords = c.split(' ').filter(Boolean);
  if (uWords.length > Math.max(5, cWords.length + 3)) return false;
  // Partage un préfixe d'au moins 3 caractères ou longueur proche (fautes de frappe / traduction)
  if (cWords.some(cw => cw.length >= 3 && uWords.some(uw => uw.startsWith(cw.slice(0, 3)) || cw.startsWith(uw.slice(0, 3))))) {
    return true;
  }
  return Math.abs(u.length - c.length) <= Math.max(3, Math.ceil(c.length * 0.6));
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
      filteredQuestions = QUESTIONS.filter(q =>
        q.difficulty === 'Hard' || q.rarity === 'Legendary' || q.rarity === 'Mythic'
      );
      selectedCats = [...new Set(filteredQuestions.map(q => q.category))];

      if (filteredQuestions.length === 0) {
        return interaction.reply({
          embeds: [embedBuilder.error('Quiz', 'Aucune question difficile disponible.')],
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }

      const initialEmbed = embedBuilder.base(embedBuilder.COLORS.gaming)
        .setTitle('🔥 Mode Hard Activé !')
        .setDescription(`**${numQuestions} question${numQuestions > 1 ? 's' : ''}** difficiles vont s'enchaîner.\n\nCatégories : ${selectedCats.join(', ')}`);

      await interaction.reply({ embeds: [initialEmbed] }).catch(() => {});
    } else {
      const categories = [...new Set(QUESTIONS.map(q => q.category))].sort().slice(0, 25);
      const difficulties = [...new Set(QUESTIONS.map(q => q.difficulty).filter(Boolean))].sort();

      if (categories.length === 0) {
        return interaction.reply({
          embeds: [embedBuilder.error('Quiz', 'Aucune question disponible.')],
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }

      const buildSetupComponents = (catsSelected) => {
        const categorySelect = new StringSelectMenuBuilder()
          .setCustomId('quiz_category')
          .setPlaceholder('Choisis tes catégories...')
          .setMinValues(1)
          .setMaxValues(Math.min(categories.length, 5))
          .addOptions(categories.map(c => ({ label: c, value: c, default: catsSelected.includes(c) })));

        const difficultySelect = new StringSelectMenuBuilder()
          .setCustomId('quiz_difficulty')
          .setPlaceholder('Choisis la difficulté (optionnel)')
          .setMinValues(0)
          .setMaxValues(Math.max(1, difficulties.length))
          .addOptions(difficulties.map(d => ({ label: d, value: d, default: selectedDifficulties.includes(d) })));

        const launchBtn = new ButtonBuilder()
          .setCustomId('quiz_launch')
          .setLabel('🚀 Lancer le quiz')
          .setStyle(ButtonStyle.Success)
          .setDisabled(catsSelected.length === 0);

        return [
          new ActionRowBuilder().addComponents(categorySelect),
          new ActionRowBuilder().addComponents(difficultySelect),
          new ActionRowBuilder().addComponents(launchBtn),
        ];
      };

      const renderSetupEmbed = () => embedBuilder.base(embedBuilder.COLORS.gaming)
        .setTitle('🧠 Sélection du Quiz')
        .setDescription(
          `Choisis tes catégories puis clique sur **Lancer le quiz**.\n\n` +
          `**Questions :** ${numQuestions}\n` +
          `**Catégories :** ${selectedCats.length ? selectedCats.join(', ') : '_aucune_'}\n` +
          `**Difficultés :** ${selectedDifficulties.length ? selectedDifficulties.join(', ') : '_toutes_'}`
        );

      const response = await interaction.reply({
        embeds: [renderSetupEmbed()],
        components: buildSetupComponents([]),
        fetchReply: true,
      }).catch(err => logger.error('[Quiz] Erreur reply initial:', err));

      if (!response) return;

      const launched = await new Promise((resolve) => {
        const collector = response.createMessageComponentCollector({
          filter: i => i.user.id === interaction.user.id && ['quiz_category', 'quiz_difficulty', 'quiz_launch'].includes(i.customId),
          time: 45_000,
        });

        collector.on('collect', async (i) => {
          try {
            if (i.customId === 'quiz_category') {
              selectedCats = i.values;
              await i.update({ embeds: [renderSetupEmbed()], components: buildSetupComponents(selectedCats) }).catch(() => {});
            } else if (i.customId === 'quiz_difficulty') {
              selectedDifficulties = i.values;
              await i.update({ embeds: [renderSetupEmbed()], components: buildSetupComponents(selectedCats) }).catch(() => {});
            } else if (i.customId === 'quiz_launch') {
              await i.update({
                content: `🎮 **Quiz lancé !**\n${numQuestions} question${numQuestions > 1 ? 's' : ''} à venir.\nCatégories : ${selectedCats.join(', ')}${selectedDifficulties.length ? `\nDifficultés : ${selectedDifficulties.join(', ')}` : ''}`,
                embeds: [],
                components: [],
              }).catch(() => {});
              collector.stop('launched');
            }
          } catch {}
        });

        collector.on('end', (_, reason) => {
          resolve(reason === 'launched' || selectedCats.length > 0);
        });
      });

      if (!launched || selectedCats.length === 0) {
        await interaction.editReply({ content: 'Temps écoulé ou aucune catégorie sélectionnée.', components: [], embeds: [] }).catch(() => {});
        return;
      }

      filteredQuestions = QUESTIONS.filter(q => selectedCats.includes(q.category));
      if (selectedDifficulties.length > 0) {
        filteredQuestions = filteredQuestions.filter(q => selectedDifficulties.includes(q.difficulty));
      }
      if (!filteredQuestions.length) {
        await interaction.editReply({ content: 'Aucune question ne correspond à ces critères.', components: [], embeds: [] }).catch(() => {});
        return;
      }
    }

    const answeredKeys = await getAnsweredQuestions(interaction.user.id);
    const availableQuestions = filteredQuestions.filter(q => !answeredKeys.includes(questionKey(q)));
    const questionsPool = availableQuestions.length >= numQuestions ? availableQuestions : filteredQuestions;
    const shuffled = [...questionsPool].sort(() => Math.random() - 0.5);
    const questionsToAsk = shuffled.slice(0, Math.min(numQuestions, shuffled.length));

    let totalXP = 0;
    let correctCount = 0;
    const scores = new Map();

    for (let i = 0; i < questionsToAsk.length; i++) {
      const question = questionsToAsk[i];
      const questionNum = i + 1;
      const timeoutSec = question.timeLimit || 30;
      const rarityColor = RARITY_COLORS[question.rarity] || embedBuilder.COLORS.gaming;
      const isMultipleChoice = question.type === 'multiple_choice';
      const qKey = questionKey(question);

      const quizEmbed = embedBuilder.quiz(question, rarityColor, timeoutSec)
        .setTitle(`🧠 Question ${questionNum}/${questionsToAsk.length} : ${question.category} [${question.rarity}]`);

      if (isMultipleChoice && question.options) {
        const optionsText = question.options.join('\n');
        quizEmbed.setDescription(`${quizEmbed.data.description}\n\n**Options :**\n${optionsText}`);
      }

      const components = [];
      if (isMultipleChoice && question.options) {
        const buttonRow = new ActionRowBuilder();
        question.options.forEach((opt, idx) => {
          buttonRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`quiz_option_${idx}`)
              .setLabel(opt.substring(0, 80))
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
        const buttonFilter = i => i.user.id === interaction.user.id && i.customId.startsWith('quiz_option_');
        try {
          const buttonInteraction = await questionMsg.awaitMessageComponent({ filter: buttonFilter, time: timeoutSec * 1000 });
          const selectedIdx = parseInt(buttonInteraction.customId.split('_')[2], 10);
          const selectedAnswer = question.options[selectedIdx] || '';
          const isCorrect = selectedAnswer === question.answer || selectedAnswer.startsWith(String(question.answer || '').substring(0, 2));

          answered = true;

          if (isCorrect) {
            const displayName = buttonInteraction.member?.displayName || buttonInteraction.user.username;
            totalXP += question.xp;
            correctCount++;
            scores.set(buttonInteraction.user.id, (scores.get(buttonInteraction.user.id) || 0) + question.xp);

            await markQuestionAsAnswered(buttonInteraction.user.id, qKey);
            await XPService.progressMission(buttonInteraction.user.id, buttonInteraction.user.username, 'quiz_answered', 1, interaction.guild).catch(() => {});
            try { require('../../services/NexusBus').publish('quiz.answered', { guildId: interaction.guild?.id || null, actors: [buttonInteraction.user.id], data: { xp: question.xp } }); } catch {}
            await XPService.addXP(buttonInteraction.user.id, buttonInteraction.user.username, question.xp, interaction.guild).catch(() => {});

            await buttonInteraction.update({
              embeds: [embedBuilder.success(
                'Bonne réponse !',
                `🎉 **${displayName}** a trouvé !\nLa réponse était **${question.answer}**.\n\n✨ **+${question.xp} XP**`
              )],
              components: [],
            }).catch(() => {});
          } else {
            await buttonInteraction.update({
              embeds: [embedBuilder.error(
                'Mauvaise réponse !',
                `❌ La réponse était **${question.answer}**.`
              )],
              components: [],
            }).catch(() => {});
          }
        } catch {
          await interaction.followUp({
            embeds: [embedBuilder.error(
              'Temps écoulé !',
              `⏰ Personne n'a répondu. La réponse était **${question.answer}**.`
            )],
          }).catch(() => {});
        }
      } else {
        const aiChecksByUser = new Map(); // userId -> nb appels juge IA pour cette question
        const msgCollector = interaction.channel.createMessageCollector({
          filter: m => !m.author.bot,
          time: timeoutSec * 1000,
        });

        msgCollector.on('collect', async (msg) => {
          try {
            if (answered) return;

            let isCorrect = isStrictMatch(msg.content, question.answer);
            if (!isCorrect && isPlausibleForAI(msg.content, question.answer)) {
              const checks = aiChecksByUser.get(msg.author.id) || 0;
              if (checks < 2 && RateLimiter.consumeUserQuota(msg.author.id).ok) {
                aiChecksByUser.set(msg.author.id, checks + 1);
                isCorrect = await this.validateAnswerWithAI(msg.content, question.answer, question.category, { allowAI: true });
              }
            }

            if (answered || !isCorrect) return; // revérification atomique après l'await
            answered = true;
            msgCollector.stop('answered');

            const displayName = msg.member?.displayName || msg.author.username;
            totalXP += question.xp;
            correctCount++;
            scores.set(msg.author.id, (scores.get(msg.author.id) || 0) + question.xp);

            await markQuestionAsAnswered(msg.author.id, qKey);
            await XPService.progressMission(msg.author.id, msg.author.username, 'quiz_answered', 1, interaction.guild).catch(() => {});
            try { require('../../services/NexusBus').publish('quiz.answered', { guildId: interaction.guild?.id || null, actors: [msg.author.id], data: { xp: question.xp } }); } catch {}
            await XPService.addXP(msg.author.id, msg.author.username, question.xp, interaction.guild).catch(() => {});

            await msg.reply({
              embeds: [embedBuilder.success(
                'Bonne réponse !',
                `🎉 **${displayName}** a trouvé !\nLa réponse était **${question.answer}**.\n\n✨ **+${question.xp} XP**`
              )],
            }).catch(() => {});
          } catch (err) {
            logger.warn(`[Quiz] Erreur collecteur : ${err.message}`);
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

      if (i < questionsToAsk.length - 1) {
        await new Promise(r => setTimeout(r, 2000));
      }
    }

    // Rivalités automatiques : les deux meilleurs joueurs du quiz s'affrontent
    try {
      const Features = require('../../services/ai/Features');
      if (interaction.guild && scores.size >= 2 && await Features.isEnabled('rivalites')) {
        const top = [...scores.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
        const winnerId = top[0][1] > top[1][1] ? top[0][0] : null;
        await require('../../services/RivalryService')
          .recordMatch(interaction.guild.id, top[0][0], top[1][0], winnerId, 'quiz')
          .catch(() => null);
      }
    } catch {}

    if (questionsToAsk.length > 1) {
      await interaction.followUp({
        embeds: [embedBuilder.base(embedBuilder.COLORS.gaming)
          .setTitle('🏆 Quiz terminé !')
          .setDescription(`**Résultats :**\n📊 ${correctCount}/${questionsToAsk.length} bonnes réponses\n✨ **+${totalXP} XP** au total`)
          .setFooter({ text: 'Nexus Quiz' })],
      }).catch(() => {});
    }
  },

  async validateAnswerWithAI(userAnswer, correctAnswer, category, { allowAI = true } = {}) {
    if (isStrictMatch(userAnswer, correctAnswer)) return true;
    if (!allowAI || !LLMService.enabled) return false;

    try {
      const result = await LLMService.generateJSON({
        prompt: QUIZ_JUDGE_PROMPT(userAnswer, correctAnswer, category),
        schemaHint: '{ "correct": true | false }',
        tier: 'chat',
        allowFallback: false,
      });

      if (result && typeof result.correct === 'boolean') {
        return result.correct;
      }
    } catch (err) {
      logger.warn('[Quiz] Erreur validation IA: ' + err.message);
    }

    return false;
  },
};

module.exports._isStrictMatch = isStrictMatch;
module.exports._isPlausibleForAI = isPlausibleForAI;
module.exports._questionKey = questionKey;
