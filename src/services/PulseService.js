/**
 * PulseService — capteur de rythme du serveur.
 * Compteurs par tranche de 5 min en mémoire (messages, auteurs distincts),
 * vocal courant via VoiceTrackerService._live, jeux en cours via les présences.
 * Base de référence par (jour-semaine × heure de Cotonou) en moyenne mobile,
 * consolidée toutes les heures dans PulseBaseline.
 */
const PulseBaseline = require('../database/models/PulseBaseline');
const InitiativeLog = require('../database/models/InitiativeLog');
const VoiceTrackerService = require('./VoiceTrackerService');
const NexusBus = require('./NexusBus');
const logger = require('../utils/logger');

const BUCKET_MS = 5 * 60_000;
const TIMEZONE = 'Africa/Porto-Novo';
const KEEP_BUCKETS = 16; // ~80 min d'historique en mémoire

// bucketKey = `${guildId}:${bucketStart}` → { msgs, authors:Set, voiceSum, voiceSamples }
const buckets = new Map();
let client = null;

function bucketStart(t = Date.now()) { return Math.floor(t / BUCKET_MS) * BUCKET_MS; }

function getBucket(guildId, t = Date.now()) {
  const key = `${guildId}:${bucketStart(t)}`;
  let b = buckets.get(key);
  if (!b) {
    b = { msgs: 0, authors: new Set(), voiceSum: 0, voiceSamples: 0 };
    buckets.set(key, b);
    // Élagage : garder les KEEP_BUCKETS plus récents par guilde
    const prefix = `${guildId}:`;
    const keys = [...buckets.keys()].filter(k => k.startsWith(prefix)).sort();
    while (keys.length > KEEP_BUCKETS) buckets.delete(keys.shift());
  }
  return b;
}

/** O(1), appelé depuis messageCreate pour chaque message humain. */
function recordMessage(guildId, channelId, authorId) {
  if (!guildId || !authorId) return;
  const b = getBucket(guildId);
  b.msgs++;
  b.authors.add(authorId);
}

/** Échantillonne le vocal courant dans le bucket actif (appelé par le cron horaire). */
function sampleVoice(guildId) {
  if (!client || !guildId) return;
  let n = 0;
  for (const [, s] of VoiceTrackerService._live) {
    const ch = client.channels.cache.get(s.channelId);
    if (ch && ch.guildId === guildId) n++;
  }
  const b = getBucket(guildId);
  b.voiceSum += n;
  b.voiceSamples++;
}

function localParts(t = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE, weekday: 'short', hour: 'numeric', hour12: false,
  }).formatToParts(new Date(t));
  const get = (type) => parts.find(p => p.type === type)?.value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { dow: dowMap[get('weekday')] ?? 0, hour: parseInt(get('hour'), 10) % 24 };
}

/** Qui joue à quoi en ce moment (présences en cache, non-bots). */
function playingNow(guildId) {
  if (!client) return [];
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return [];
  const byGame = new Map();
  for (const presence of guild.presences.cache.values()) {
    const member = presence.member;
    if (!member || member.user?.bot) continue;
    for (const a of presence.activities || []) {
      if (a.type !== 0 || !a.name) continue; // 0 = Playing
      if (!byGame.has(a.name)) byGame.set(a.name, { game: a.name, n: 0, users: [] });
      const g = byGame.get(a.name);
      g.n++;
      if (g.users.length < 5) g.users.push(member.id);
    }
  }
  return [...byGame.values()].sort((a, b) => b.n - a.n);
}

function voiceNow(guildId) {
  if (!client || !guildId) return 0;
  let n = 0;
  for (const [, s] of VoiceTrackerService._live) {
    const ch = client.channels.cache.get(s.channelId);
    if (ch && ch.guildId === guildId) n++;
  }
  return n;
}

/**
 * Photo de l'ambiance actuelle.
 * mood : 'mort' | 'calme' | 'normal' | 'chaud' | 'inconnu' (pas de baseline)
 */
async function situation(guildId) {
  const now = Date.now();
  const { dow, hour } = localParts(now);
  const cur = getBucket(guildId, now);
  const prev = getBucket(guildId, now - BUCKET_MS);

  const msgRate = ((cur.msgs + prev.msgs) / 2);           // moy. msgs / 5 min
  const authors = new Set([...cur.authors, ...prev.authors]).size;
  const voice = voiceNow(guildId);
  const playing = playingNow(guildId);

  let baseline = null;
  try {
    baseline = await PulseBaseline.findOne({ guildId, dow, hour }).lean();
  } catch {}

  let mood = 'inconnu';
  let ratio = null;
  if (baseline && baseline.msgEwma > 0) {
    ratio = msgRate / baseline.msgEwma;
    mood = ratio < 0.4 ? 'mort' : ratio < 0.9 ? 'calme' : ratio < 1.6 ? 'normal' : 'chaud';
  } else if (msgRate === 0 && authors === 0) {
    mood = 'mort';
  } else {
    mood = 'normal';
  }

  // Course des clans du jour (heure de Cotonou) : top 3 par XP quotidienne
  let clanRace = null;
  try {
    const ClanDailyXP = require('../database/models/ClanDailyXP');
    const Clan = require('../database/models/Clan');
    const day = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
    const rows = await ClanDailyXP.find({ day, xp: { $gt: 0 } }).sort({ xp: -1 }).limit(3).lean();
    if (rows.length) {
      const clans = await Clan.find({ _id: { $in: rows.map(r => r.clanId) } }).select('name tag').lean();
      const byId = Object.fromEntries(clans.map(c => [String(c._id), c]));
      clanRace = rows.map(r => ({
        clanId: r.clanId,
        tag: byId[r.clanId]?.tag || '???',
        name: byId[r.clanId]?.name || 'inconnu',
        xp: r.xp,
      }));
    }
  } catch {}

  return {
    hourLocal: hour, dow, mood,
    msgRate: Math.round(msgRate * 10) / 10,
    baselineRate: baseline ? Math.round(baseline.msgEwma * 10) / 10 : null,
    ratio: ratio ? Math.round(ratio * 100) / 100 : null,
    authors, voice, playing,
    clanRace,
    lastInitiativeAt: await InitiativeLog.findOne({ guildId, status: 'sent' }).sort({ sentAt: -1 }).select('sentAt').lean().then(d => d?.sentAt || null).catch(() => null),
    lastFacts: NexusBus.recent(5).map(e => ({ type: e.type, at: e.at, actors: e.actors.length })),
  };
}

/** Consolidation horaire : EWMA par (guild, dow, hour) depuis les buckets de l'heure écoulée. */
async function consolidateHourly(clientRef) {
  client = clientRef || client;
  const now = Date.now();
  const hourStart = Math.floor(now / 3600_000) * 3600_000;
  const guildIds = new Set([...buckets.keys()].map(k => k.split(':')[0]));

  for (const guildId of guildIds) {
    // Buckets des 60 dernières minutes
    let msgs = 0, authors = new Set(), voiceSum = 0, voiceN = 0;
    for (let t = hourStart - 3600_000; t < hourStart; t += BUCKET_MS) {
      const b = buckets.get(`${guildId}:${t}`);
      if (!b) continue;
      msgs += b.msgs;
      for (const a of b.authors) authors.add(a);
      voiceSum += b.voiceSum; voiceN += b.voiceSamples;
    }
    const nBuckets = 12;
    const msgAvg = msgs / nBuckets;
    const authAvg = authors.size / nBuckets; // approximation (union sur l'heure)
    const voiceAvg = voiceN ? voiceSum / voiceN : 0;
    if (msgs === 0 && voiceN === 0) continue; // pas de données → ne pas polluer la baseline

    const { dow, hour } = localParts(hourStart - 60_000); // créneau écoulé
    try {
      const doc = await PulseBaseline.findOneAndUpdate(
        { guildId, dow, hour },
        {
          $inc: { samples: 1 },
          $set: { guildId, dow, hour },
        },
        { upsert: true, new: true }
      );
      // EWMA alpha 0.3
      const a = 0.3;
      await PulseBaseline.updateOne(
        { _id: doc._id },
        {
          $set: {
            msgEwma:     doc.msgEwma     ? doc.msgEwma     * (1 - a) + msgAvg  * a : msgAvg,
            authorsEwma: doc.authorsEwma ? doc.authorsEwma * (1 - a) + authAvg  * a : authAvg,
            voiceEwma:   doc.voiceEwma   ? doc.voiceEwma   * (1 - a) + voiceAvg * a : voiceAvg,
          },
        }
      );
    } catch (e) {
      logger.warn(`[Pulse] consolidation ${guildId} : ${e.message}`);
    }
  }
}

/** Échantillonne le vocal chaque minute (cron) pour la baseline. */
function sampleVoiceAll(clientRef) {
  client = clientRef || client;
  if (!client) return;
  const guildIds = new Set();
  for (const g of client.guilds.cache.values()) guildIds.add(g.id);
  for (const gid of guildIds) sampleVoice(gid);
}

function init(c) {
  if (client) return;
  client = c;
  // Le vocal alimente aussi les compteurs : on rééchantillonne à chaque événement vocal
  NexusBus.on('voice.joined', () => sampleVoiceAll(c));
  NexusBus.on('voice.left',  () => sampleVoiceAll(c));
  logger.info('[Pulse] Capteur initialisé');
}

module.exports = {
  init, recordMessage, situation, consolidateHourly, sampleVoiceAll,
  _buckets: buckets, BUCKET_MS, TIMEZONE,
};
