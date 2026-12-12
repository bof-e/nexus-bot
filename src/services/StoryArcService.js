/**
 * StoryArcService — arcs narratifs de plusieurs jours (phase 5).
 * Un boss nommé d'après le lore revient chaque jour, un peu plus fort.
 * dailyTick() (cron) crée l'arc si nécessaire ; le détecteur storyArc
 * émet l'occasion ~20 h après le dernier chapitre ; storyBeat le publie
 * et avance l'arc.
 */
const StoryArc = require('../database/models/StoryArc');
const MemoryItem = require('../database/models/MemoryItem');
const User = require('../database/models/User');
const voice = require('./initiative/voice');
const logger = require('../utils/logger');

const ARC_GAP_DAYS = 5;                    // min entre la fin d'un arc et le suivant
const BEAT_GAP_MS = 20 * 3600_000;         // ~1 chapitre / jour
const TOTAL_DAYS = 5;

const ARCHETYPES = [
  { name: 'La Griffe Numérique',       epithet: 'celle qui a effacé un salon entier' },
  { name: 'Docteur Tire-au-sort',      epithet: 'le cursed du vendor' },
  { name: 'Madame Pulsion',            epithet: "l'insomnie en personne" },
  { name: 'Le Rat des Salles Vocales', epithet: 'il était là quand personne ne parlait' },
];

/** Nom du boss : dérivé du lore si le membre a consenti, sinon archétype au hasard. */
async function nameFromLore(guildId) {
  const lore = await MemoryItem.findOne({ guildId, kind: 'lore' })
    .sort({ createdAt: -1 }).select('text source').lean().catch(() => null);
  if (lore?.text) {
    // « Lore serveur : message culte de X — … » → vérifier consentement + non opt-out
    const m = lore.text.match(/culte de ([\w'-]{2,24})/);
    if (m) {
      const u = await User.findOne({ username: m[1] }).select('memoryConsent initiativeOptOut').lean().catch(() => null);
      if (u?.memoryConsent && !u?.initiativeOptOut) {
        return { name: `Le Fantôme de ${m[1]}`, epithet: 'une anecdote devenue entité', loreSource: lore.source || '' };
      }
    }
    const a = ARCHETYPES[Math.floor(Math.random() * ARCHETYPES.length)];
    return { ...a, loreSource: lore.source || '' };
  }
  return { ...ARCHETYPES[Math.floor(Math.random() * ARCHETYPES.length)], loreSource: '' };
}

/** Crée un arc si aucun actif et si le dernier est assez vieux. */
async function ensureArc(guild) {
  const active = await StoryArc.findOne({ guildId: guild.id, status: 'active' }).lean().catch(() => null);
  if (active) return active;

  const last = await StoryArc.findOne({ guildId: guild.id })
    .sort({ createdAt: -1 }).select('status doneAt createdAt').lean().catch(() => null);
  if (last) {
    const ended = last.doneAt || last.createdAt;
    if (last.status === 'active' || Date.now() - ended.getTime() < ARC_GAP_DAYS * 864e5) return null;
  }

  const who = await nameFromLore(guild.id);
  const channels = await voice.allowedChannels().catch(() => []);
  let channelId = null;
  for (const id of channels) {
    const ch = await guild.channels.fetch(id).catch(() => null);
    if (ch?.isTextBased()) { channelId = id; break; }
  }
  // lastBeatAt = maintenant - 19 h → le 1er chapitre part dans l'heure
  return StoryArc.create({
    guildId: guild.id, ...who, channelId, totalDays: TOTAL_DAYS,
    lastBeatAt: new Date(Date.now() - BEAT_GAP_MS + 3600_000),
  }).catch(e => { logger.warn(`[StoryArc] création : ${e.message}`); return null; });
}

/** Arc actif dont le prochain chapitre est dû. */
async function dueArc(guildId) {
  return StoryArc.findOne({
    guildId, status: 'active',
    lastBeatAt: { $lt: new Date(Date.now() - BEAT_GAP_MS) },
  }).lean().catch(() => null);
}

/** Avance l'arc après publication du chapitre ; 'done' au dernier jour. */
async function recordBeat(arcId) {
  const arc = await StoryArc.findById(arcId).catch(() => null);
  if (!arc || arc.status !== 'active') return null;
  arc.day += 1;
  arc.lastBeatAt = new Date();
  if (arc.day >= arc.totalDays) { arc.status = 'done'; arc.doneAt = new Date(); }
  await arc.save().catch(() => {});
  return arc;
}

/** Cron quotidien : crée l'arc du jour pour chaque guilde. */
async function dailyTick(client) {
  for (const guild of client.guilds.cache.values()) {
    await ensureArc(guild).catch(() => {});
  }
}

module.exports = { ensureArc, dueArc, recordBeat, dailyTick, nameFromLore, BEAT_GAP_MS, TOTAL_DAYS };
