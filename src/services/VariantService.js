const UserRepository = require('../database/UserRepository');
const LLMService    = require('./ai/LLMService');
const logger        = require('../utils/logger');

/**
 * Variantes de formulations générées par IA (une fois par mois).
 *
 * Principe : la STRUCTURE reste codée en dur (questions, boutons,
 * catégories, gabarits). Seules les ACCROCHES textuelles varient.
 * Toute variante invalide → fallback sur le texte par défaut.
 *
 * Stockage : Setting 'ai_variants' = JSON { cle: "texte" }
 */

const SETTING_KEY = 'ai_variants';
const VARIANT_VERSION = 'v1';

// Gabarits à faire varier — clé stable → texte par défaut
const TEMPLATES = {
  onb_q1: '🎮 Quel(s) jeu(x) tu joues mainly ?',
  onb_q2: '🖥️ Ta plateforme principale ?',
  onb_q3: '🕐 Tes créneaux de jeu habituels ?',
  onb_consent: 'Veux-tu que Nexus se souvienne de tes réponses (jeu, plateforme, horaires) pour te suggérer du monde compatible ? Tu pourras tout effacer avec `/memoire tout-oublier`.',
  quiz_intro: '🎮 **Quiz time !** Voici une question — le premier qui répond juste gagne de l\'XP !',
  recap_intro: '📊 Voici le récap de ta semaine sur Nexus :',
};

let _cache = null;
let _cacheAt = 0;
const CACHE_MS = 10 * 60_000;

async function _load() {
  if (_cache && Date.now() - _cacheAt < CACHE_MS) return _cache;
  const raw = await UserRepository.getSetting(SETTING_KEY).catch(() => null);
  try { _cache = raw ? JSON.parse(raw) : {}; } catch { _cache = {}; }
  _cacheAt = Date.now();
  return _cache;
}

function _valid(text) {
  return typeof text === 'string' && text.trim().length > 0 && text.length <= 160 && !text.includes('</');
}

/** Retourne la formulation à utiliser : variante IA si valide, sinon défaut. */
async function get(key) {
  const fallback = TEMPLATES[key] || key;
  const variants = await _load();
  const v = variants[key];
  return _valid(v) ? v : fallback;
}

/** Régénère toutes les variantes (cron mensuel). */
async function generateMonthly() {
  try {
    const result = await LLMService.generateJSON({
      purpose: 'variant',
      system: `Tu es Nexus, l'IA sarcastique d'un serveur Discord gaming.
Réécris les formulations suivantes pour qu'elles varient d'une fois sur l'autre, GARDANT le même sens et le même ton.
Règles : une phrase courte chacune, emoji OK, JAMAIS de "</", JSON strict.`,
      prompt: Object.entries(TEMPLATES)
        .map(([k, t]) => `"${k}": "${t}"`)
        .join(',\n'),
      schemaHint: '{ "onb_q1": "…", "onb_q2": "…", "onb_q3": "…", "onb_consent": "…", "quiz_intro": "…", "recap_intro": "…" }',
      tier: 'chat',
      allowFallback: true,
    });
    if (!result || typeof result !== 'object') {
      logger.warn('[Variants] génération vide — formulaires par défaut conservés');
      return;
    }
    const clean = {};
    for (const key of Object.keys(TEMPLATES)) {
      if (_valid(result[key])) clean[key] = result[key].trim();
    }
    if (!Object.keys(clean).length) return;
    await UserRepository.setSetting(SETTING_KEY, JSON.stringify({ ...clean, _genAt: new Date().toISOString(), _v: VARIANT_VERSION }));
    _cache = null; // invalide le cache
    logger.info(`[Variants] ${Object.keys(clean).length} formulations régénérées`);
  } catch (e) {
    logger.warn(`[Variants] génération KO : ${e.message}`);
  }
}

module.exports = { get, generateMonthly, TEMPLATES };
