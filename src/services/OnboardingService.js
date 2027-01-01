const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const UserRepository  = require('../database/UserRepository');
const MemoryItem      = require('../database/models/MemoryItem');
const LFGPost         = require('../database/models/LFGPost');
const embedBuilder    = require('../utils/embedBuilder');
const logger          = require('../utils/logger');

// État des onboarding en cours : userId -> { guildId, step, answers, expiresAt }
const _sessions = new Map();
const SESSION_TTL = 15 * 60_000;

setInterval(() => {
  const now = Date.now();
  for (const [uid, s] of _sessions) {
    if (s.expiresAt < now) _sessions.delete(uid);
  }
}, SESSION_TTL).unref();

const QUESTIONS = [
  {
    key: 'jeu',
    title: '🎮 À quel(s) jeu(x) joues-tu le plus souvent ?',
    choices: ['Valorant', 'League of Legends', 'Fortnite', 'Minecraft', 'Apex Legends'],
    category: 'jeu',
  },
  {
    key: 'plateforme',
    title: '🖥️ Ta plateforme principale ?',
    choices: ['PC', 'PlayStation', 'Xbox', 'Switch', 'Mobile'],
    category: 'plateforme',
  },
  {
    key: 'horaire',
    title: '🕐 Tes créneaux de jeu habituels ?',
    choices: ['Soir (18h-24h)', 'Après-midi', 'Week-end', 'Plutôt tôt le matin'],
    category: 'horaire',
  },
];

function rowFor(step, session) {
  const q = QUESTIONS[step];
  const row = new ActionRowBuilder();
  for (const choice of q.choices) {
    const safe = choice.replace(/[^a-z0-9]/gi, '').slice(0, 20);
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`onb_${session.userId}_${step}_${safe}`)
        .setLabel(choice.slice(0, 80))
        .setStyle(ButtonStyle.Primary)
    );
  }
  return row;
}

async function askQuestion(user, session, step) {
  const q = QUESTIONS[step];
  const VariantService = require('./VariantService');
  const title = await VariantService.get(`onb_q${step + 1}`).catch(() => q.title);
  try {
    await user.send({
      content: `<@${user.id}> **Nexus** — ${title}`,
      components: [rowFor(step, session)],
    });
  } catch {
    logger.debug(`[Onboarding] DM impossible pour ${user.username}`);
    _sessions.delete(user.id);
  }
}

async function finish(user, session, guild) {
  _sessions.delete(user.id);
  const answers = session.answers;

  // Les réponses d'onboarding ne donnent plus de rôle par recherche de nom :
  // ce mécanisme pouvait sélectionner un rôle privilégié. Les rôles opt-in
  // restent gérés par /reactionrole avec les contrôles de hiérarchie.

  // Consentement mémoire : on demande explicitement avant d'écrire des faits
  try {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`onbmem_${user.id}_oui`).setLabel('Oui, souviens-toi de moi').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`onbmem_${user.id}_non`).setLabel('Non merci').setStyle(ButtonStyle.Secondary),
    );
    await user.send({
      embeds: [embedBuilder.base(0x3498DB)
        .setTitle('🧠 Mémoire Nexus')
        .setDescription('Veux-tu que Nexus se souvienne de tes réponses (jeu, plateforme, horaires) pour te suggérer du monde compatible ? Tu pourras tout effacer avec `/memoire tout-oublier`.')],
      components: [row],
    });
    _sessions.set(user.id, { ...session, awaitingConsent: true });
  } catch {
    await sendSuggestions(user, session, guild);
  }
}

async function saveFacts(user, session) {
  const itemStatus = require('./EmbeddingService').enabled() ? 'pending' : 'ready';
  const facts = [];
  for (const q of QUESTIONS) {
    const value = session.answers[q.key];
    if (!value) continue;
    facts.push({
      guildId: session.guildId, kind: 'user_fact', discordId: user.id,
      category: q.category, text: `${q.category} : ${value}`,
      source: 'onboarding', status: itemStatus,
    });
  }
  if (facts.length) await MemoryItem.insertMany(facts).catch(e => logger.warn(`[Onboarding] faits : ${e.message}`));
  const User = require('../database/models/User');
  await User.updateOne({ discordId: user.id }, { $set: { memoryConsent: true, memoryAsked: true } }, { upsert: true }).catch(() => {});
}

async function sendSuggestions(user, session, guild) {
  const game = session.answers.jeu;
  const lines = [];
  try {
    const gameToken = String(game.split(' ')[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lfg = await LFGPost.findOne({ closed: false, expiresAt: { $gt: Date.now() }, game: new RegExp(gameToken, 'i') })
      .sort({ createdAt: -1 }).lean().catch(() => null);
    if (lfg) lines.push(`🎮 Un **LFG ${game}** est ouvert — rejoins-le pour trouver du monde !`);
    else lines.push(`🎮 Lance un **/lfg creer** pour ${game} si tu veux trouver des coéquipiers.`);
    lines.push('👥 Rejoins un **clan** avec `/clan` — Nexus saura qui joue à tes jeux et te proposera du monde compatible.');
  } catch {
    lines.push('🎮 Lance un **/lfg creer** pour trouver du monde, et rejoins un clan avec **/clan**.');
  }
  try {
    await user.send({
      embeds: [embedBuilder.base(0x2ECC71)
        .setTitle('🚀 Tu es prêt !')
        .setDescription('Voici comment démarrer :\n\n' + lines.join('\n') + '\n\nBon jeu et bienvenue !')],
    });
  } catch {}
}

async function handleButton(interaction) {
  const id = interaction.customId;
  if (id.startsWith('onbmem_')) {
    const [, userId, choice] = id.split('_');
    if (interaction.user.id !== userId) {
      return interaction.reply({ content: 'Ce choix ne t\'appartient pas.', flags: MessageFlags.Ephemeral });
    }
    const session = _sessions.get(userId);
    if (!session || session.expiresAt < Date.now()) {
      _sessions.delete(userId);
      return interaction.reply({ content: 'Cette session d\'accueil a expiré.', flags: MessageFlags.Ephemeral });
    }
    _sessions.delete(userId);
    await interaction.deferUpdate().catch(() => {});
    if (choice === 'oui') {
      try {
        await saveFacts(interaction.user, session);
        await interaction.user.send({ content: '✅ Mémoire activée — Nexus se souviendra de tes réponses.' }).catch(() => {});
      } catch {
        await interaction.user.send({ content: '⚠️ Impossible d\'enregistrer ta mémoire pour le moment.' }).catch(() => {});
      }
    }
    const guild = interaction.client.guilds.cache.get(session.guildId) || interaction.guild;
    if (guild) await sendSuggestions(interaction.user, session, guild);
    return;
  }

  if (!id.startsWith('onb_')) return;
  const parts = id.split('_');
  const userId = parts[1];
  const step = Number(parts[2]);
  const choice = parts.slice(3).join('_');
  const session = _sessions.get(userId);
  if (!session || session.expiresAt < Date.now()) {
    _sessions.delete(userId);
    return interaction.reply({ content: 'Cette session d\'accueil a expiré.', flags: MessageFlags.Ephemeral });
  }
  if (interaction.user.id !== userId) {
    return interaction.reply({ content: 'Ces questions sont pour le nouveau membre.', flags: MessageFlags.Ephemeral });
  }

  const q = QUESTIONS[step];
  const fullChoice = q.choices.find(c => c.replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase() === choice.toLowerCase()) || choice;
  session.answers[q.key] = fullChoice;
  session.step = step + 1;
  _sessions.set(userId, session);
  await interaction.deferUpdate().catch(() => {});

  if (session.step < QUESTIONS.length) {
    await askQuestion(interaction.user, session, session.step);
  } else {
    const guild = interaction.client.guilds.cache.get(session.guildId);
    await finish(interaction.user, session, guild);
  }
}

/** Démarre l'onboarding DM d'un nouveau membre (appelé par guildMemberAdd). */
async function start(member) {
  const userId = member.user.id;
  const session = {
    userId, guildId: member.guild.id,
    step: 0, answers: {}, expiresAt: Date.now() + SESSION_TTL,
  };
  _sessions.set(userId, session);
  await askQuestion(member.user, session, 0);
}

module.exports = { start, handleButton, FEATURES_KEY: 'accueil_ia' };
