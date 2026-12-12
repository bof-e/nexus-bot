/**
 * LoreService — mémoire des faits marquants publics (plan phase 4).
 * Écrit des MemoryItem kind 'lore' UNIQUEMENT à partir de faits structurés
 * du bus (identifiants, nombres, tags de clans) — jamais de texte de membre.
 * TTL 90 jours, recherche par mots-clés ($text), sans vecteur ni coût IA.
 */
const MemoryItem = require('../database/models/MemoryItem');
const NexusBus = require('./NexusBus');
const logger = require('../utils/logger');

const TTL_MS = 90 * 86400_000;
const DEDUPE_MS = 7 * 86400_000; // même fait pas deux fois par semaine

let client = null;

const nameOf = (id) =>
  client?.guilds?.cache?.first()?.members?.cache?.get(id)?.user?.username
  || client?.users?.cache?.get(id)?.username
  || 'un membre';

/** Écrit un fait de lore si absent depuis 7 j. source = clé de dédup. */
async function record(guildId, source, text) {
  try {
    const dup = await MemoryItem.findOne({ guildId, kind: 'lore', source })
      .select('createdAt').lean();
    if (dup && Date.now() - new Date(dup.createdAt).getTime() < DEDUPE_MS) return null;
    return await MemoryItem.create({
      guildId, kind: 'lore', text: text.slice(0, 300),
      source, status: 'ready', category: 'autre',
      expiresAt: new Date(Date.now() + TTL_MS),
    });
  } catch (e) {
    logger.warn(`[Lore] ${e.message}`);
    return null;
  }
}

function onEvent(evt) {
  const gid = evt.guildId;
  if (!gid) return;
  const d = evt.data || {};
  const [a, b] = evt.actors || [];

  switch (evt.type) {
    case 'duel.finished': {
      if (d.draw || !a || !b) {
        if (a && b) record(gid, `lore:duel:${a}:${b}:${new Date(evt.at).toISOString().slice(0, 10)}`,
          `Match nul entre ${nameOf(a)} et ${nameOf(b)} — personne n'a bronché.`);
        break;
      }
      const w = d.winnerId === a ? a : b;
      const l = w === a ? b : a;
      record(gid, `lore:duel:${w}:${l}:${new Date(evt.at).toISOString().slice(0, 10)}`,
        `${nameOf(w)} a battu ${nameOf(l)} en duel.`);
      break;
    }
    case 'badge.awarded': {
      if (!d.secret || !a) break;
      record(gid, `lore:badge:${a}:${d.badge?.name || '?'}:${new Date(evt.at).toISOString().slice(0, 10)}`,
        `${nameOf(a)} a débloqué le badge secret « ${d.badge?.name || '???'} ».`);
      break;
    }
    case 'territory.captured': {
      record(gid, `lore:territory:${(evt.clanIds || [])[0] || d.tag}:${new Date(evt.at).toISOString().slice(0, 10)}`,
        `Le clan [${d.tag || '???'}] ${d.clanName || d.name || ''} a capturé un territoire vocal.`.replace(/  +/g, ' '));
      break;
    }
    case 'event.finished': {
      if (d.eventId === 'boss_raid') {
        record(gid, `lore:raid:${new Date(evt.at).toISOString().slice(0, 10)}`,
          `Un boss raid s'est terminé (${evt.channelId ? 'salon #' + evt.channelId : 'serveur'}).`);
      }
      break;
    }
    case 'level.up': {
      // Faits ronds seulement — le reste est déjà annoncé par l'Announcer
      if ([10, 25, 50, 100].includes(d.level) && a) {
        record(gid, `lore:level:${a}:${d.level}`,
          `${nameOf(a)} a atteint le niveau ${d.level}.`);
      }
      break;
    }
    default: break;
  }
}

/**
 * Récupère une référence de lore pertinente pour une occasion.
 * Recherche par mots-clés simples sur les faits de l'occasion.
 * @returns {string|null} une phrase de lore ou null.
 */
async function recall(guildId, occasion) {
  try {
    const facts = occasion?.facts || {};
    const terms = [facts.game, facts.tag, facts.name, facts.clanName, facts.badge]
      .filter(Boolean).map(String);
    const query = terms.length
      ? { guildId, kind: 'lore', status: 'ready', $text: { $search: terms.join(' ') } }
      : { guildId, kind: 'lore', status: 'ready' };
    const items = await MemoryItem.find(query).sort({ createdAt: -1 }).limit(5).lean();
    if (!items.length) return null;
    // Pas de lore citant un membre en opt-out
    const optOut = await require('../database/models/User').find({
      initiativeOptOut: true,
      discordId: { $in: (occasion?.targets?.users || []) },
    }).select('username').lean().catch(() => []);
    const banned = new Set(optOut.map(u => u.username));
    const pick = items.find(i => ![...banned].some(n => i.text.includes(n))) || items[0];
    return pick?.text || null;
  } catch { return null; }
}

function init(c) {
  client = c;
  NexusBus.on('any', (evt) => { try { onEvent(evt); } catch {} });
  logger.info('[Lore] Mémoire des faits marquants activée');
}

module.exports = { init, record, recall };
