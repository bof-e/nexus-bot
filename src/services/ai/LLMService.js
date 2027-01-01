const OpenAI = require('openai');
const config  = require('../../../config');
const UsageTracker = require('./UsageTracker');
const logger  = require('../../utils/logger');

// ─────────────────────────────────────────────────────────────────────────────
// LLMService — client DeepSeek (principal) + secours Gemini optionnel.
// Toutes les valeurs viennent de config.ai (lues une fois dans config/index.js).
// ─────────────────────────────────────────────────────────────────────────────

const AFTER    = config.ai.fallbackAfterFailures;
const COOLDOWN = config.ai.fallbackCooldownSec * 1000;

function mkProvider(apiKey, baseURL, name) {
  return {
    name,
    client: new OpenAI({ apiKey, baseURL, timeout: 30_000, maxRetries: 0 }), // plafond dur : 30 s par appel
  };
}

// Un client OpenAI sans clé lève une exception : ne construire que si la clé existe.
const primary = config.ai.deepseekKey
  ? mkProvider(config.ai.deepseekKey, config.ai.deepseekBaseUrl, 'deepseek')
  : null;

// Chaîne de secours dans l'ordre : Gemini (optionnel) puis OpenRouter (optionnel).
// Chacun n'existe que si sa clé et son modèle sont configurés.
const fallbacks = [];
if (config.ai.fallbackEnabled && config.ai.geminiKey && config.ai.models.fallback) {
  fallbacks.push({ ...mkProvider(config.ai.geminiKey, config.ai.geminiBaseUrl, 'gemini'), model: config.ai.models.fallback, cooldownUntil: 0 });
}
if (config.ai.openrouterKey && config.ai.models.openrouter) {
  fallbacks.push({ ...mkProvider(config.ai.openrouterKey, config.ai.openrouterBaseUrl, 'openrouter'), model: config.ai.models.openrouter, cooldownUntil: 0 });
}

const state = {
  failures:      0,
  fallbackUntil: primary ? 0 : Infinity, // sans DeepSeek, les secours servent seuls
  lastSwitchAt:  null,
  lastAlertAt:   0,
  lastCallAt:    null,
  lastProvider:  null,
  lastError:     null,
  // Index du secours actif dans `fallbacks` (-1 = principal)
  activeFallback: -1,
};
let onAlert = null; // branché par ready.js : (message) => LogService.log(guild, 'IA', …)

function classify(err) {
  const s = err?.status;
  if (s === 402) return 'balance';
  if (s === 401 || s === 403) return 'auth';
  if (s === 400 || s === 422) return 'bad_request';
  return 'transient'; // 429, 5xx, délai dépassé, réseau (déjà réessayé par le SDK)
}

function alertOnce(text) { // au plus une alerte par heure
  if (Date.now() - state.lastAlertAt < 3_600_000) return;
  state.lastAlertAt = Date.now();
  if (onAlert) {
    Promise.resolve(onAlert(text)).catch(e => logger.warn(`[LLM] Alerte : ${e.message}`));
  }
}

function modelFor(provider, tier) {
  if (fallbacks.includes(provider)) return provider.model;
  return tier === 'smart' ? config.ai.models.smart : config.ai.models.chat;
}

/**
 * Appel bas niveau chat.completions avec bascule éventuelle vers le secours.
 * allowFallback = false pour l'extraction de mémoire, la modération et la vision :
 * ces appels échouent sans jamais envoyer de données à Google.
 * Retourne { message, usage, provider }.
 */
// Champs de message acceptés par les endpoints compatibles OpenAI.
// Tout le reste (refusal, annotations, logprobs…) est supprimé — les
// providers stricts (Gemini) rejettent les champs null inconnus.
const MSG_FIELDS = ['role', 'content', 'name', 'tool_calls', 'tool_call_id'];

function sanitizeMessage(m) {
  if (!m || typeof m !== 'object') return m;
  const clean = {};
  for (const k of MSG_FIELDS) {
    const v = m[k];
    if (v !== undefined && v !== null) clean[k] = v;
  }
  // content doit toujours être présent sous forme string/tableau
  if (clean.content === undefined) clean.content = typeof m.content === 'string' || Array.isArray(m.content) ? m.content : '';
  // tool_calls : ne garder que les champs utiles, arguments en string
  if (Array.isArray(clean.tool_calls)) {
    clean.tool_calls = clean.tool_calls.map(tc => ({
      id: tc.id,
      type: 'function',
      function: { name: tc.function?.name, arguments: tc.function?.arguments ?? '{}' },
    }));
  }
  return clean;
}

async function tryProvider(provider, params, tier) {
  const model = modelFor(provider, tier);
  const cleanParams = {
    ...params,
    messages: params.messages?.map(sanitizeMessage),
  };
  // DeepSeek : désactiver thinking uniquement sur les modèles reasoner quand des tools sont actifs
  if (provider.name === 'deepseek' && /reasoner/i.test(model)) {
    cleanParams.thinking = { type: 'disabled' };
  }
  const res = await provider.client.chat.completions.create({ ...cleanParams, model });
  state.lastCallAt = new Date();
  state.lastProvider = provider.name;
  state.lastError = null;
  return { message: res.choices[0].message, usage: res.usage, provider: provider.name };
}

async function complete(params, { allowFallback = true, tier = 'chat' } = {}) {
  // Sans DeepSeek, les appels sensibles (vision, extraction mémoire,
  // modération) ne doivent JAMAIS partir chez un secours.
  if (!primary && !allowFallback) {
    throw Object.assign(new Error('IA indisponible : aucun fournisseur configuré'), { kind: 'unavailable' });
  }

  const inFallbackWindow = primary && allowFallback && Date.now() < state.fallbackUntil;
  const useFallbacks = fallbacks.length > 0 && (!primary || inFallbackWindow);

  if (useFallbacks) {
    // Essaie chaque secours disponible (hors cooldown 60s) ; le premier qui répond gagne.
    let lastErr = null;
    const now = Date.now();
    for (const fb of fallbacks) {
      if (fb.cooldownUntil && now < fb.cooldownUntil) continue;
      try {
        const r = await tryProvider(fb, params, tier);
        state.activeFallback = fallbacks.indexOf(fb);
        return r;
      } catch (err) {
        err.kind = classify(err);
        lastErr = err;
        state.lastError = { kind: err.kind, message: String(err.message || '').slice(0, 140), at: new Date(), provider: fb.name };
        if (err.kind === 'bad_request') throw err; // même requête → inutile d'essayer les autres
        fb.cooldownUntil = Date.now() + 60_000;
      }
    }
    if (lastErr) throw lastErr;
  }

  if (!primary) {
    throw Object.assign(new Error('IA indisponible : aucun fournisseur configuré'), { kind: 'unavailable' });
  }

  try {
    const r = await tryProvider(primary, params, tier);
    state.failures = 0;
    state.activeFallback = -1;
    return r;
  } catch (err) {
    const kind = classify(err);
    err.kind = kind;
    state.lastError = { kind, message: String(err.message || '').slice(0, 140), at: new Date(), provider: primary.name };
    if (kind === 'bad_request') {
      // Si le modèle configuré est rejeté, tenter la chaîne de secours si autorisé
      if (fallbacks.length && allowFallback) {
        alertOnce(`DeepSeek a rejeté la requête (modèle ${modelFor(primary, tier)} ?) : bascule secours.`);
        state.fallbackUntil = Date.now() + COOLDOWN;
        state.lastSwitchAt = new Date();
        return complete(params, { allowFallback, tier });
      }
      throw err;
    }

    // solde ou clé : bascule immédiate ; transient : après AFTER échecs
    state.failures += (kind === 'balance' || kind === 'auth') ? AFTER : 1;
    if (kind === 'balance' || kind === 'auth') {
      alertOnce(`DeepSeek refuse les requêtes (${kind}). Vérifier la clé ou le solde.`);
    }
    if (fallbacks.length && allowFallback && state.failures >= AFTER) {
      state.failures = 0;
      state.fallbackUntil = Date.now() + COOLDOWN;
      state.lastSwitchAt = new Date();
      alertOnce('Bascule sur les modèles de secours.');
      return complete(params, { allowFallback, tier });
    }
    throw err;
  }
}

async function chatCompletion({ messages, tools, maxTokens = 800, temperature = 0.85, topP = 0.95, responseFormat = null, allowFallback = true, tier = 'chat', purpose = 'chat' }) {
  // Garde centrale : aucune commande ne doit contourner le budget quotidien.
  // Les appels en cours peuvent finir, mais les nouveaux sont bloqués ici.
  if (await UsageTracker.isOverBudget()) {
    throw Object.assign(new Error('Budget IA quotidien atteint'), { kind: 'budget' });
  }
  const params = { messages, max_tokens: maxTokens, temperature, top_p: topP };
  if (tools?.length) params.tools = tools;
  if (responseFormat) params.response_format = responseFormat;
  const { message, usage, provider } = await complete(params, { allowFallback, tier });
  UsageTracker.record(usage, provider, purpose).catch(() => {});
  return { message, provider };
}

/** Appel ponctuel sans historique ni outils. Renvoie le texte ou null. */
async function generateOnce({ system, prompt, allowFallback = true, tier = 'chat', purpose = 'chat' }) {
  if (!enabled) return null;
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  try {
    const { message, provider } = await chatCompletion({ messages, maxTokens: 800, allowFallback, tier, purpose });
    return message?.content?.trim() || null;
  } catch (err) {
    logger.warn(`[LLM] generateOnce (${err.kind || err.status || 'err'}) : ${err.message}`);
    return null;
  }
}

/** Sortie JSON structurée. Renvoie l'objet parsé ou null. */
async function generateJSON({ system, prompt, schemaHint, allowFallback = true, tier = 'smart', purpose = 'chat' }) {
  if (!enabled) return null;
  const sys = (system ? system + '\n' : '') + 'Réponds uniquement en json valide.';
  const user = prompt + (schemaHint ? `\n\nFormat json attendu : ${schemaHint}` : '');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { message, provider } = await chatCompletion({
        messages: [
          { role: 'system', content: sys },
          { role: 'user',   content: user },
        ],
        responseFormat: { type: 'json_object' },
        maxTokens: 1200,
        temperature: 0.4,
        allowFallback,
        tier,
        purpose,
      });
      const text = message?.content?.trim();
      if (!text) return null;
      return JSON.parse(text);
    } catch (err) {
      if (err instanceof SyntaxError || err?.name === 'SyntaxError') continue; // JSON invalide → réessai
      logger.warn(`[LLM] generateJSON (${err.kind || err.status || 'err'}) : ${err.message}`);
      return null;
    }
  }
  return null;
}

/** Vision via deepseek-flash. Jamais de secours (données personnelles). */
async function describeImage({ prompt, imageUrls, allowFallback = false }) {
  if (!enabled) return null;
  const content = [{ type: 'text', text: prompt }];
  for (const url of (imageUrls || []).slice(0, 4)) {
    content.push({ type: 'image_url', image_url: { url } });
  }
  try {
    const { message } = await chatCompletion({
      messages: [{ role: 'user', content }],
      maxTokens: 600,
      allowFallback,
    });
    return message?.content?.trim() || null;
  } catch (err) {
    logger.warn(`[LLM] describeImage (${err.kind || err.status || 'err'}) : ${err.message}`);
    return null;
  }
}

const enabled = !!(primary || fallbacks.length);

/** État courant pour /ai statut. */
function status() {
  const activeName = state.activeFallback >= 0 ? fallbacks[state.activeFallback]?.name : null;
  return {
    enabled,
    deepseekKey:   !!config.ai.deepseekKey,
    geminiKey:     !!config.ai.geminiKey,
    openrouterKey: !!config.ai.openrouterKey,
    provider: primary
      ? (fallbacks.length && Date.now() < state.fallbackUntil ? (activeName || fallbacks[0].name) : 'deepseek')
      : (fallbacks.length ? (activeName || fallbacks[0].name) : null),
    modelChat:   config.ai.models.chat,
    modelSmart:  config.ai.models.smart,
    lastCallAt:  state.lastCallAt,
    lastProvider: state.lastProvider,
    lastError:   state.lastError,
    fallback: {
      configured: fallbacks.length > 0,
      providers:  fallbacks.map(f => f.name),
      active:     fallbacks.length > 0 && Date.now() < state.fallbackUntil,
      activeUntil: state.fallbackUntil && state.fallbackUntil !== Infinity ? new Date(state.fallbackUntil) : null,
      lastSwitchAt: state.lastSwitchAt,
    },
  };
}

/** Vrai si l'erreur justifie une réponse de repli côté messageCreate. */
function isHardDown(err) {
  return err?.kind === 'balance' || err?.kind === 'auth' || err?.kind === 'unavailable';
}

module.exports = {
  enabled,
  chatCompletion,
  generateOnce,
  generateJSON,
  describeImage,
  status,
  isHardDown,
  setAlertHandler: (fn) => { onAlert = fn; },
  _state: state, // exposé pour les tests
};
