const { GoogleGenAI } = require('@google/genai');
const config = require('../../config');
const UsageTracker = require('./ai/UsageTracker');
const logger = require('../utils/logger');

let client = null;
let lastWarnAt = 0;
let lastError = null;
let lastErrorAt = null;

function apiKey() {
  return config.ai.geminiKey || process.env.GEMINI_API_KEY || null;
}

function getClient() {
  if (client) return client;
  const key = apiKey();
  if (!key) return null;
  client = new GoogleGenAI({ apiKey: key });
  return client;
}

// Cache LRU pour les vecteurs de requêtes (1 h)
const CACHE_TTL = 3600_000;
const cache = new Map(); // `${mode}:${text}` -> { vector, at }
const CACHE_MAX = 500;

function cacheGet(key) {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() - e.at > CACHE_TTL) { cache.delete(key); return null; }
  return e.vector;
}
function cacheSet(key, vector) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { vector, at: Date.now() });
}

function enabled() {
  return config.ai.memoryEnabled !== false && !!apiKey();
}

function status() {
  return {
    enabled: enabled(),
    model: config.ai.embeddingModel,
    dim: config.ai.embeddingDim,
    cacheSize: cache.size,
    lastError,
    lastErrorAt,
  };
}

/**
 * Produit les vecteurs d'une liste de textes.
 * mode : 'document' (RETRIEVAL_DOCUMENT) ou 'query' (RETRIEVAL_QUERY).
 * Renvoie un tableau de vecteurs dans l'ordre, ou null si indisponible.
 */
async function embed(texts, mode = 'document') {
  if (!enabled() || !Array.isArray(texts) || !texts.length) return null;
  const ai = getClient();
  if (!ai) return null;

  try {
    const res = await ai.models.embedContent({
      model: config.ai.embeddingModel,
      contents: texts.map(t => String(t).slice(0, 2000)),
      config: {
        outputDimensionality: config.ai.embeddingDim,
        taskType: mode === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT',
      },
    });
    const vectors = (res.embeddings || []).map(e => e.values);
    if (vectors.length !== texts.length) return null;

    lastError = null;
    // Comptage dans AIUsage (embeddingCalls)
    UsageTracker.recordEmbeddingCalls(texts.length).catch(() => {});

    if (mode === 'query') {
      texts.forEach((t, i) => cacheSet(`${mode}:${t}`, vectors[i]));
    }
    return vectors;
  } catch (e) {
    lastError = String(e.message || 'erreur inconnue').slice(0, 140);
    lastErrorAt = new Date();
    if (Date.now() - lastWarnAt > 3600_000) {
      lastWarnAt = Date.now();
      logger.warn(`[Embedding] Indisponible : ${lastError} — repli mots-clés actif`);
    }
    return null;
  }
}

/** embed avec cache pour les requêtes (1 h). */
async function embedQuery(text) {
  const hit = cacheGet(`query:${text}`);
  if (hit) return hit;
  const [vector] = (await embed([text], 'query')) || [];
  return vector || null;
}

module.exports = { embed, embedQuery, enabled, status };
