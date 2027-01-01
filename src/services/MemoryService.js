const MemoryItem = require('../database/models/MemoryItem');
const User = require('../database/models/User');
const EmbeddingService = require('./EmbeddingService');
const LLMService = require('./ai/LLMService');
const config = require('../../config');
const logger = require('../utils/logger');

const MAX_FACTS_PER_USER = 50;
const PENDING_BATCH = 50;
// Atlas $vectorSearch renvoie un score cosinus normalisé (1+cos)/2 :
// 0,80 ≈ similarité réelle ~0,60 ; 0,97 ≈ quasi-doublon.
const VECTOR_THRESHOLD = 0.80;
const DUPLICATE_THRESHOLD = 0.97;

const CATEGORIES = ['jeu', 'rang', 'plateforme', 'preference', 'horaire', 'autre'];

const EXTRACT_SYSTEM = `Tu extrais des faits durables sur un membre Discord à partir d'un échange.
Règles STRICTES :
- Uniquement ce que le MEMBRE dit de LUI-MÊME (jeux, main, rang, plateforme, horaires, préférences).
- JAMAIS : santé, religion, opinions politiques, orientation, adresse, numéros, ni info sur un tiers.
- Réponds en JSON : { "faits": [{ "texte": "fait court <300 car.", "categorie": "jeu|rang|plateforme|preference|horaire|autre" }] }
- Au plus 3 faits. Liste vide si rien de durable ou en cas de doute.`;

function memoryEnabled() {
  return config.ai.memoryEnabled !== false;
}

async function hasConsent(discordId) {
  if (!discordId) return false;
  const u = await User.findOne({ discordId }).select('memoryConsent').lean();
  return !!u?.memoryConsent;
}

/**
 * Extraction post-échange (tâche de fond, jamais bloquante).
 * Appelée depuis AgentService après chaque réponse.
 */
async function extract({ guildId, discordId, userText, replyText }) {
  if (!memoryEnabled() || !discordId) return;
  try {
    if (!(await hasConsent(discordId))) return;
    // Filtre bon marché : pas d'appel LLM pour les messages trop courts ou sans
    // tournure à la première personne (rien d'extractible).
    const t = String(userText || '').trim();
    if (t.length < 25 || !/\b(je|j'|mon|ma|mes|moi|je suis|j'aime|je joue|je préfère)\b/i.test(t)) return;
    const json = await LLMService.generateJSON({
      system: EXTRACT_SYSTEM,
      purpose: 'memory',
      prompt: `Message du membre : """\n${String(userText).slice(0, 1500)}\n"""\nRéponse de Nexus : """\n${String(replyText).slice(0, 1500)}\n"""`,
      schemaHint: '{ "faits": [{ "texte": "", "categorie": "" }] }',
      tier: 'smart',
      allowFallback: false, // données personnelles : jamais chez un provider de secours
    });
    const faits = Array.isArray(json?.faits) ? json.faits.slice(0, 3) : [];
    for (const f of faits) {
      const text = String(f.texte || '').trim().slice(0, 300);
      if (!text) continue;
      const category = CATEGORIES.includes(f.categorie) ? f.categorie : 'autre';
      await MemoryItem.create({
        guildId, kind: 'user_fact', discordId, category, text,
        source: 'chat', status: 'pending',
      });
    }
  } catch (e) {
    logger.warn(`[Memory] extract : ${e.message}`);
  }
}

/** Tâche cron : vectorise les faits pending (par lots de 50). */
let _running = false;
async function processPending() {
  if (_running || !memoryEnabled() || !EmbeddingService.enabled()) return;
  _running = true;
  try {
    const pending = await MemoryItem.find({ status: 'pending' })
      .sort({ createdAt: 1 }).limit(PENDING_BATCH)
      .select('guildId kind discordId text source').lean();
    if (!pending.length) return;

    const vectors = await EmbeddingService.embed(pending.map(p => p.text), 'document');
    if (!vectors) return; // Gemini indisponible → les faits restent pending

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      const vector = vectors[i];
      try {
        // Doublon ? similarité > 0.92 sur les faits du même membre
        if (item.kind === 'user_fact' && item.discordId) {
          const dup = await findDuplicate(item.guildId, item.discordId, vector);
          if (dup) {
            await MemoryItem.deleteOne({ _id: item._id });
            await MemoryItem.updateOne({ _id: dup._id }, {
              text: item.text, embedding: vector, embeddingModel: config.ai.embeddingModel,
              embeddingDim: config.ai.embeddingDim, status: 'ready',
            });
            continue;
          }
        }
        await MemoryItem.updateOne({ _id: item._id }, {
          embedding: vector, embeddingModel: config.ai.embeddingModel,
          embeddingDim: config.ai.embeddingDim, status: 'ready',
        });
      } catch (e) {
        logger.warn(`[Memory] vectorisation ${item._id} : ${e.message}`);
      }
    }

    // Plafond : 50 faits par membre
    await enforceCap();
  } catch (e) {
    logger.warn(`[Memory] processPending : ${e.message}`);
  } finally {
    _running = false;
  }
}

/** Recherche le doublon le plus proche déjà vectorisé (score > 0.92). */
async function findDuplicate(guildId, discordId, vector) {
  try {
    const [hit] = await MemoryItem.aggregate([
      { $vectorSearch: {
          index: 'memory_vector', path: 'embedding', queryVector: vector,
          numCandidates: 50, limit: 1,
          filter: { guildId, kind: 'user_fact', discordId, status: 'ready' },
      } },
      { $project: { _id: 1, score: { $meta: 'vectorSearchScore' } } },
      { $match: { score: { $gte: DUPLICATE_THRESHOLD } } },
    ]);
    return hit || null;
  } catch {
    return null; // index absent → pas de détection de doublon
  }
}

async function enforceCap() {
  const ids = await MemoryItem.distinct('discordId', { kind: 'user_fact' });
  for (const id of ids) {
    const count = await MemoryItem.countDocuments({ discordId: id, kind: 'user_fact' });
    if (count > MAX_FACTS_PER_USER) {
      const excess = count - MAX_FACTS_PER_USER;
      await MemoryItem.find({ discordId: id, kind: 'user_fact' })
        .sort({ createdAt: 1 }).limit(excess)
        .select('_id').then(docs => MemoryItem.deleteMany({ _id: { $in: docs.map(d => d._id) } }));
    }
  }
}

/**
 * Recherche de mémoire (faits d'un membre ou base de connaissance).
 * memberId : null → kb_chunk ; discordId → user_fact du membre.
 * Pour user_fact, ne renvoie que les catégories non sensibles des autres membres.
 */
async function search({ guildId, kind = 'user_fact', discordId = null, query, requesterId = null, extraFilter = {} }) {
  if (!memoryEnabled() || !query) return [];
  if (kind === 'user_fact' && !(await hasConsent(discordId || requesterId))) return [];

  // Vectoriel si possible
  const vector = await EmbeddingService.embedQuery(query);
  if (vector) {
    try {
      const filter = { guildId, kind, status: 'ready', ...extraFilter };
      if (kind === 'user_fact') {
        filter.discordId = discordId || requesterId;
      }
      const hits = await MemoryItem.aggregate([
        { $vectorSearch: {
            index: 'memory_vector', path: 'embedding', queryVector: vector,
            numCandidates: 100, limit: 5, filter,
        } },
        { $project: { text: 1, category: 1, source: 1, discordId: 1, score: { $meta: 'vectorSearchScore' } } },
        { $match: { score: { $gte: VECTOR_THRESHOLD } } },
      ]);
      if (hits.length) return hits;
    } catch (e) {
      logger.debug(`[Memory] vectorSearch KO (${e.message}), repli $text`);
    }
  }

  // Repli mots-clés
  const q = { guildId, kind, ...extraFilter, $text: { $search: query } };
  if (kind === 'user_fact') q.discordId = discordId || requesterId;
  return MemoryItem.find(q).limit(5).select('text category source discordId');
}

/** Variante : recherche dans les faits de TOUS les membres (matchmaking), filtrée. */
async function searchAllUserFacts({ guildId, query, requesterId }) {
  if (!memoryEnabled()) return [];
  const consentedIds = await User.find({ memoryConsent: true }).distinct('discordId');
  if (!consentedIds.length) return [];
  const vector = await EmbeddingService.embedQuery(query);
  if (vector) {
    try {
      return await MemoryItem.aggregate([
        { $vectorSearch: {
            index: 'memory_vector', path: 'embedding', queryVector: vector,
            numCandidates: 100, limit: 8,
            filter: { guildId, kind: 'user_fact', status: 'ready', category: { $in: SHAREABLE_CATEGORIES }, discordId: { $in: consentedIds } },
        } },
        { $project: { text: 1, category: 1, source: 1, discordId: 1, score: { $meta: 'vectorSearchScore' } } },
        { $match: { score: { $gte: VECTOR_THRESHOLD } } },
      ]);
    } catch {}
  }
  return MemoryItem.find({ guildId, kind: 'user_fact', category: { $in: SHAREABLE_CATEGORIES }, discordId: { $in: consentedIds }, $text: { $search: query } })
    .limit(8).select('text category source discordId');
}

/** Catégories qu'un tiers peut consulter (matchmaking) — pas 'preference' ni 'autre'. */
const SHAREABLE_CATEGORIES = ['jeu', 'rang', 'plateforme', 'horaire'];

module.exports = {
  memoryEnabled,
  hasConsent,
  extract,
  processPending,
  search,
  searchAllUserFacts,
  SHAREABLE_CATEGORIES,
  CATEGORIES,
};
