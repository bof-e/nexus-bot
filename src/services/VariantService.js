const UserRepository = require('../database/UserRepository');
const LLMService    = require('./ai/LLMService');
const logger        = require('../utils/logger');

/**
 * Variantes de formulations générées par IA (une fois par mois).
 *
 * Principe : la STRUCTURE reste codée en dur (questions, boutons,
 * catégories, gabarits). Seules les ACCROCHES textuelles varient.
 * Chaque clé dispose d'un pool de variantes par défaut (et jusqu'à 3 variantes IA).
 */

const SETTING_KEY = 'ai_variants';
const VARIANT_VERSION = 'v2';

// Gabarits par défaut — clé stable → liste de formulations naturelles
const TEMPLATES = {
  onb_q1: [
    '🎮 À quel(s) jeu(x) joues-tu le plus souvent ?',
    '🕹️ Quel est ton jeu principal en ce moment ?',
  ],
  onb_q2: [
    '🖥️ Sur quelle plateforme joues-tu principalement ?',
    '🎮 Ta plateforme de jeu principale ?',
  ],
  onb_q3: [
    '🕐 Quels sont tes créneaux de jeu habituels ?',
    '⏰ À quel moment es-tu le plus souvent en ligne pour jouer ?',
  ],
  onb_consent: [
    'Veux-tu que Nexus retienne tes réponses (jeu, plateforme, horaires) pour te proposer des coéquipiers compatibles ? Tu pourras tout effacer avec `/memoire tout-oublier`.',
  ],
  quiz_intro: [
    '🧠 **Quiz flash** — premier à trouver, premier récompensé.',
    '⚡ **Question surprise** — voyons qui a le meilleur réflexe.',
    '🎯 **Défi rapide** — réponds juste avant les autres pour prendre l\'XP.',
  ],
  recap_intro: [
    '📊 Voici le point complet sur l\'activité de la semaine :',
    '📈 Bilan hebdomadaire du serveur :',
    '🗓️ Ce qu\'il s\'est passé cette semaine sur le serveur :',
  ],
};

let _cache = null;
let _cacheAt = 0;
const CACHE_MS = 10 * 60_000;
const _lastByKey = new Map();

async function _load() {
  if (_cache && Date.now() - _cacheAt < CACHE_MS) return _cache;
  const raw = await UserRepository.getSetting(SETTING_KEY).catch(() => null);
  try { _cache = raw ? JSON.parse(raw) : {}; } catch { _cache = {}; }
  _cacheAt = Date.now();
  return _cache;
}

function _valid(text) {
  return typeof text === 'string' && text.trim().length > 0 && text.length <= 180 && !text.includes('</');
}

function _pick(key, pool) {
  if (!pool.length) return key;
  if (pool.length === 1) return pool[0];
  const prev = _lastByKey.get(key);
  const candidates = pool.filter(x => x !== prev);
  const chosen = (candidates.length ? candidates : pool)[Math.floor(Math.random() * (candidates.length ? candidates.length : pool.length))];
  _lastByKey.set(key, chosen);
  return chosen;
}

/** Retourne une formulation variée : pool IA si valide, sinon pool par défaut. */
async function get(key) {
  const defaults = Array.isArray(TEMPLATES[key]) ? TEMPLATES[key] : [TEMPLATES[key] || key];
  const variants = await _load();
  const stored = variants[key];
  if (Array.isArray(stored)) {
    const validList = stored.filter(_valid);
    if (validList.length) return _pick(key, validList);
  } else if (_valid(stored)) {
    return stored;
  }
  return _pick(key, defaults);
}

/** Régénère 3 variantes par clé (cron mensuel). */
async function generateMonthly() {
  try {
    const result = await LLMService.generateJSON({
      purpose: 'variant',
      system: `Tu es Nexus, l'IA d'un serveur Discord gaming.
Pour chaque clé, propose 3 formulations courtes et variées (ton sobre, naturel, complice, jamais enfantin).
Règles : max 160 caractères par phrase, emoji sobre OK, JAMAIS de "</", JSON strict avec un tableau de 3 chaînes par clé.`,
      prompt: Object.entries(TEMPLATES)
        .map(([k, list]) => `"${k}": "${list[0]}"`)
        .join(',\n'),
      schemaHint: '{ "onb_q1": ["…","…","…"], "onb_q2": ["…","…","…"], "onb_q3": ["…","…","…"], "onb_consent": ["…"], "quiz_intro": ["…","…","…"], "recap_intro": ["…","…","…"] }',
      tier: 'chat',
      allowFallback: true,
    });
    if (!result || typeof result !== 'object') {
      logger.warn('[Variants] génération vide — formulaires par défaut conservés');
      return;
    }
    const clean = {};
    for (const key of Object.keys(TEMPLATES)) {
      const val = result[key];
      if (Array.isArray(val)) {
        const list = val.map(s => String(s || '').trim()).filter(_valid).slice(0, 3);
        if (list.length) clean[key] = list;
      } else if (_valid(val)) {
        clean[key] = [val.trim()];
      }
    }
    if (!Object.keys(clean).length) return;
    await UserRepository.setSetting(SETTING_KEY, JSON.stringify({ ...clean, _genAt: new Date().toISOString(), _v: VARIANT_VERSION }));
    _cache = null; // invalide le cache
    logger.info(`[Variants] ${Object.keys(clean).length} jeux de formulations régénérés`);
  } catch (e) {
    logger.warn(`[Variants] génération KO : ${e.message}`);
  }
}

module.exports = { get, generateMonthly, TEMPLATES };
