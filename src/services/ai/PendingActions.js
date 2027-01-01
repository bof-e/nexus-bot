const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const PendingAction = require('../../database/models/PendingAction');
const ToolRegistry = require('./ToolRegistry');
const LogService = require('../LogService');
const logger = require('../../utils/logger');

// Actions write/mod en attente de confirmation : id -> { entries: [{ tool, args }], requesterId, expiresAt }
const pending = new Map();
const inFlight = new Set(); // verrou synchrone contre double-clic pendant le claim DB
const TTL_MS = 2 * 60_000;

// Nettoyage périodique des actions expirées
setInterval(() => {
  const now = Date.now();
  for (const [id, e] of pending) {
    if (e.expiresAt < now) pending.delete(id);
  }
}, 60_000).unref();

function persistPending(id, requesterId, entries, expiresAt) {
  PendingAction.create({
    actionId: id,
    requesterId,
    entries: entries.map(it => ({ toolName: it.tool.name, args: it.args })),
    expiresAt: new Date(expiresAt),
  }).catch(() => {});
}

/**
 * Crée une action en attente et renvoie { id, row, content }.
 * Le message avec les boutons doit être envoyé par l'appelant.
 */
function create({ tool, args, requesterId, previewText, channel }) {
  const id = crypto.randomUUID().slice(0, 8);
  const expiresAt = Date.now() + TTL_MS;
  const entries = [{ tool, args }];
  pending.set(id, { entries, requesterId, expiresAt });
  persistPending(id, requesterId, entries, expiresAt);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ai:confirm:${id}`).setLabel('Confirmer').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ai:cancel:${id}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  );

  const content = `**Action en attente de confirmation** (${tool.name})\n${previewText || tool.preview?.(args) || ''}\n_*Expire dans 2 minutes. Seul le demandeur peut confirmer._*`;

  return { id, row, content, channel };
}

/** Regroupe plusieurs actions dans un seul aperçu (un seul message, une paire de boutons). */
function createBatch({ items, requesterId }) {
  const id = crypto.randomUUID().slice(0, 8);
  const expiresAt = Date.now() + TTL_MS;
  const entries = items.map(it => ({ tool: it.tool, args: it.args }));
  pending.set(id, { entries, requesterId, expiresAt, isBatch: true });
  persistPending(id, requesterId, entries, expiresAt);

  const lines = items.map((it, i) => `${i + 1}. **${it.tool.name}** — ${it.previewText || it.tool.preview?.(it.args) || ''}`);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ai:confirm:${id}`).setLabel('Tout confirmer').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ai:cancel:${id}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  );
  const content = `**Actions en attente de confirmation**\n${lines.join('\n')}\n_*Expire dans 2 minutes. Seul le demandeur peut confirmer._*`;
  return { id, row, content };
}

/**
 * Gère les clics sur les boutons ai:confirm:<id> / ai:cancel:<id>.
 * Appelé depuis interactionCreate.
 */
async function handleButton(interaction) {
  const [, decision, id] = interaction.customId.split(':');
  let entry = pending.get(id);
  const wasInMemory = Boolean(entry);

  if (!entry) {
    const doc = await PendingAction.findOne({ actionId: id }).lean().catch(() => null);
    if (doc) {
      const rebuilt = (doc.entries || [])
        .map(e => ({ tool: ToolRegistry.get(e.toolName), args: e.args }))
        .filter(e => e.tool);
      if (rebuilt.length) {
        entry = {
          entries: rebuilt,
          requesterId: doc.requesterId,
          expiresAt: new Date(doc.expiresAt).getTime(),
          isBatch: rebuilt.length > 1,
        };
      }
    }
  }

  if (!entry || Date.now() > entry.expiresAt) {
    pending.delete(id);
    PendingAction.deleteOne({ actionId: id }).catch(() => {});
    return interaction.update({ content: 'Action expirée (2 min dépassées).', components: [] }).catch(() => {});
  }
  if (interaction.user.id !== entry.requesterId) {
    return interaction.reply({ content: 'Seul l\'auteur de la demande peut confirmer.', flags: MessageFlags.Ephemeral });
  }

  if (inFlight.has(id)) {
    return interaction.reply({ content: 'Action déjà en cours de traitement.', flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  inFlight.add(id);
  try {
    pending.delete(id);
    const claimed = await PendingAction.findOneAndDelete({ actionId: id, requesterId: interaction.user.id }).lean().catch(() => null);
    if (!wasInMemory && !claimed) {
      return interaction.update({ content: 'Action déjà traitée ou expirée.', components: [] }).catch(() => {});
    }

    if (decision === 'cancel') {
      return interaction.update({ content: 'Action annulée.', components: [] }).catch(() => {});
    }

    await interaction.deferUpdate();
    const ctx = { guild: interaction.guild, channel: interaction.channel, member: interaction.member, user: interaction.user, discordId: interaction.user.id };

    if (entry.isBatch || entry.entries.length > 1) {
      const results = [];
      for (const it of entry.entries) {
        const res = await ToolRegistry.run(it.tool.name, it.args, ctx, 15_000);
        if (res?.error) {
          results.push(`❌ ${it.tool.name} : ${res.error}`);
        } else {
          results.push(`✅ ${it.tool.name} : ${res?.summary || 'exécuté'}`);
          await LogService.log(interaction.guild, 'AGENT_IA', it.tool.name, `Par <@${interaction.user.id}> : ${JSON.stringify(it.args).slice(0, 400)}`).catch(() => {});
        }
      }
      return interaction.editReply({ content: results.join('\n'), components: [] }).catch(() => {});
    }

    const { tool, args } = entry.entries[0];
    const res = await ToolRegistry.run(tool.name, args, ctx, 15_000);
    if (res?.error) {
      return interaction.editReply({ content: `❌ ${res.error}`, components: [] }).catch(() => {});
    }
    await LogService.log(interaction.guild, 'AGENT_IA', tool.name, `Par <@${interaction.user.id}> : ${JSON.stringify(args).slice(0, 400)}`).catch(() => {});
    return interaction.editReply({ content: res?.summary || 'Action exécutée.', components: [] }).catch(() => {});
  } catch (e) {
    logger.error(`[PendingActions] Exécution : ${e.message}`);
    return interaction.editReply({ content: `Erreur lors de l'exécution : ${e.message}`, components: [] }).catch(() => {});
  } finally {
    inFlight.delete(id);
  }
}

module.exports = { create, createBatch, handleButton };
