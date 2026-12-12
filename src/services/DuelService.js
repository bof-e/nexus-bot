/**
 * DuelService — logique de duel partagée entre /duel et le Gouverneur.
 * finish() = toute la résolution (XP, badges, missions, bus, rivalités).
 * propose()/handleButton() = duel organisé par Nexus avec boutons dans le salon
 * (plus de DM : le choix se fait en réponses éphémères).
 */
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, EmbedBuilder } = require('discord.js');
const XPService = require('./XPService');
const BadgeRepository = require('../database/BadgeRepository');
const UserRepository = require('../database/UserRepository');
const embedBuilder = require('../utils/embedBuilder');
const randomResponses = require('../utils/randomResponses');
const ShadowBadgeService = require('./ShadowBadgeService');
const Rivalry = require('../database/models/Rivalry');
const config = require('../../config');
const logger = require('../utils/logger');

const CHOICES = ['🪨 Pierre', '📄 Feuille', '✂️ Ciseaux'];
const WINS = { 0: 2, 1: 0, 2: 1 };
const PICK_TTL = 90_000;
const pending = new Map(); // `${a}:${b}` → { a?, b?, at, channelId, messageId }

/** Boutons de choix. L'accusé de prise en compte est éphémère pour chaque joueur. */
function choiceRow(a, b) {
  return new ActionRowBuilder().addComponents(
    CHOICES.map((label, i) =>
      new ButtonBuilder().setCustomId(`govduel:pick:${a}:${b}:${i}`).setLabel(label).setStyle(ButtonStyle.Primary)
    )
  );
}

/**
 * Propose un duel dans un salon. champion/target = utilisateurs Discord.
 * @returns {Promise<{ok, message?, reason?}>}
 */
async function propose({ channel, challenger, target }) {
  if (!channel?.isTextBased()) return { ok: false, reason: 'salon invalide' };
  if (!challenger || !target || challenger.id === target.id || target.bot) {
    return { ok: false, reason: 'cible invalide' };
  }
  const expiresAt = Date.now() + PICK_TTL;
  const embed = embedBuilder.duelChallenge(challenger, target)
    .setFooter({ text: 'Nexus organise la belle — 90 secondes pour accepter' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`govduel:ok:${challenger.id}:${target.id}:${expiresAt}`)
      .setLabel(`Accepter (${target.username})`).setStyle(ButtonStyle.Success)
  );
  const message = await channel.send({ embeds: [embed], components: [row] });
  const t = setTimeout(() => {
    message.edit({
      content: `⌛ **Défi expiré** — <@${target.id}> n'a pas répondu à temps.`,
      components: [],
    }).catch(() => {});
  }, PICK_TTL);
  t.unref?.();
  return { ok: true, message };
}

/** Routeur des boutons govduel:* (interactionCreate). */
async function handleButton(interaction) {
  const id = interaction.customId;
  const parts = id.split(':'); // govduel:ok:a:b:exp | govduel:pick:a:b:i

  if (parts[1] === 'ok') {
    const [, , aId, bId, expStr] = parts;
    const exp = expStr ? Number(expStr) : 0;
    if (exp && Date.now() > exp) {
      await interaction.update({
        content: `⌛ **Défi expiré** — délai d'acceptation dépassé.`,
        components: [],
      }).catch(() => {});
      return;
    }
    if (interaction.user.id !== bId) {
      return interaction.reply({ content: '❌ Ce défi ne t\'est pas adressé.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const key = `${aId}:${bId}`;
    const state = { a: null, b: null, at: Date.now(), message: interaction.message, timeout: null, resolving: false };
    pending.set(key, state);
    await interaction.update({
      content: `⚔️ **Duel accepté** — <@${aId}> vs <@${bId}> : chacun choisit ci-dessous. Les choix restent privés (90 s).`,
      components: [choiceRow(aId, bId)],
    }).catch(() => {});
    state.timeout = setTimeout(() => {
      if (pending.get(key) !== state) return;
      pending.delete(key);
      state.message?.edit({
        content: `⌛ **Duel expiré** — <@${aId}> vs <@${bId}> n'a pas été complété à temps.`,
        components: [],
      }).catch(() => {});
    }, PICK_TTL);
    state.timeout.unref?.();
    return;
  }

  if (parts[1] === 'pick') {
    const [, , aId, bId, idxStr] = parts;
    const idx = parseInt(idxStr, 10);
    const key = `${aId}:${bId}`;
    const st = pending.get(key);
    if (!st || Date.now() - st.at > PICK_TTL || !Number.isInteger(idx) || idx < 0 || idx >= CHOICES.length) {
      return interaction.reply({ content: '⌛ Ce duel a expiré.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const uid = interaction.user.id;
    if (uid !== aId && uid !== bId) {
      return interaction.reply({ content: '❌ Pas ton duel.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const side = uid === aId ? 'a' : 'b';
    if (st[side] != null) {
      return interaction.reply({ content: '✅ Choix déjà enregistré.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    st[side] = idx;
    await interaction.reply({ content: `✅ Choix enregistré. ${st.a == null || st.b == null ? 'En attente de l’adversaire…' : 'Résolution en cours…'}`, flags: MessageFlags.Ephemeral }).catch(() => {});

    if (st.a == null || st.b == null) return;
    if (st.resolving) return;
    st.resolving = true;
    pending.delete(key);
    clearTimeout(st.timeout);
    await st.message?.edit({ content: `⚔️ **Duel en cours** — <@${aId}> vs <@${bId}>`, components: [] }).catch(() => {});

    const guild = interaction.guild;
    const challenger = await guild.members.fetch(aId).then(m => m.user).catch(() => null);
    const target = await guild.members.fetch(bId).then(m => m.user).catch(() => null);
    if (!challenger || !target) return;

    const r = await finish(guild, challenger, target, st.a, st.b);
    const channel = interaction.channel;
    await channel.send({
      content: r.content,
      embeds: r.embed ? [r.embed] : [],
    }).catch(() => {});
    return;
  }
}

/**
 * Résolution complète d'un duel (extraite de duel.js).
 * cIdx/tIdx = index du choix (0 Pierre, 1 Feuille, 2 Ciseaux) de chacun.
 * @returns {Promise<{winner, loser, draw, embed, content}>}
 */
async function finish(guild, challenger, target, cIdx, tIdx) {
  let winner = null, loser = null, resultText = '';
  if (cIdx === tIdx) {
    resultText = `🤝 Égalité ! Les deux joueurs ont choisi **${CHOICES[cIdx]}**. Personne ne gagne d'XP.`;
  } else if (WINS[cIdx] === tIdx) {
    winner = challenger; loser = target;
  } else {
    winner = target; loser = challenger;
  }
  const wChoice = winner ? (winner.id === challenger.id ? cIdx : tIdx) : null;
  const lChoice = winner ? (winner.id === challenger.id ? tIdx : cIdx) : null;

  try {
    require('./NexusBus').publish('duel.finished', {
      guildId: guild?.id || null,
      actors: [challenger.id, target.id],
      data: { winnerId: winner?.id || null, draw: !winner },
    });
  } catch {}

  let rivalryHype = '';
  try {
    const Features = require('./ai/Features');
    if (guild && await Features.isEnabled('rivalites')) {
      const RivalryService = require('./RivalryService');
      await RivalryService.recordMatch(guild.id, challenger.id, target.id, winner?.id || null, 'duel').catch(() => null);
      if (winner) {
        rivalryHype = await RivalryService.trashTalk(guild.id, winner.id, loser.id).catch(() => null) || '';
      }
    }
  } catch {}

  if (!winner) {
    await XPService.progressMission(challenger.id, challenger.username, 'duel_played', 1, guild).catch(() => {});
    await XPService.progressMission(target.id, target.username, 'duel_played', 1, guild).catch(() => {});
    return { winner, loser, draw: true, embed: null, content: resultText };
  }

  const rewardAllowed = await require('./RivalryService')
    .claimDuelReward(guild?.id, challenger.id, target.id).catch(() => false);
  const xp = rewardAllowed ? config.xp.winDuel : 0;
  if (xp > 0) {
    await XPService.addXP(winner.id, winner.username, xp, guild);
    await XPService.addXP(loser.id, loser.username, Math.floor(xp / 3), guild);
  }

  const streak = await UserRepository.recordDuelWin(winner.id);
  await UserRepository.resetDuelStreak(loser.id);
  await XPService.progressMission(winner.id, winner.username, 'duel_won', 1, guild).catch(() => {});
  if (streak >= 5) await BadgeRepository.award(winner.id, 'undefeated');
  await XPService.progressMission(winner.id, winner.username, 'duel_played', 1, guild).catch(() => {});
  await XPService.progressMission(loser.id, loser.username, 'duel_played', 1, guild).catch(() => {});
  await ShadowBadgeService.onDuelLoss(loser.id);
  await BadgeRepository.award(winner.id, 'fighter');
  const updatedWinner = await UserRepository.incrementDuelWins(winner.id);
  if ((updatedWinner?.duelWins || 0) >= 10) await BadgeRepository.award(winner.id, 'champion');

  const embed = embedBuilder.duelResult(winner, loser, CHOICES[wChoice], CHOICES[lChoice], xp);
  if (!rewardAllowed) embed.setFooter({ text: 'Plafond de récompenses atteint pour cette paire aujourd’hui.' });
  const content = (rivalryHype ? rivalryHype + '\n' : '') +
    (randomResponses.get('duelWin', null, { winner: winner.username, loser: loser.username, xp }) || '');
  return { winner, loser, draw: false, embed, content };
}

module.exports = { propose, handleButton, finish, CHOICES, pending };
