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
    client: new OpenAI({ apiKey, baseURL, timeout: 30_000, maxRetries: name === 'deepseek' ? 2 : 0 }),
  };
}

// Un client OpenAI sans clé lève une exception : ne construire que si la clé existe.
const primary = config.ai.deepseekKey
  ? mkProvider(config.ai.deepseekKey, config.ai.deepseekBaseUrl, 'deepseek')
  : null;

const fallback = (config.ai.fallbackEnabled && config.ai.geminiKey && config.ai.models.fallback)
  ? mkProvider(config.ai.geminiKey, config.ai.geminiBaseUrl, 'gemini')
  : null;

const state = {
  failures:      0,
  fallbackUntil: primary ? 0 : Infinity, // sans DeepSeek, Gemini sert seul
  lastSwitchAt:  null,
  lastAlertAt:   0,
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
  if (provider === fallback) return config.ai.models.fallback;
  return tier === 'smart' ? config.ai.models.smart : config.ai.models.chat;
}

/**
 * Appel bas niveau chat.completions avec bascule éventuelle vers le secours.
 * allowFallback = false pour l'extraction de mémoire, la modération et la vision :
 * ces appels échouent sans jamais envoyer de données à Google.
 * Retourne { message, usage, provider }.
 */
async function complete(params, { allowFallback = true, tier = 'chat' } = {}) {
  const useFallback = !!fallback && (!primary || (allowFallback && Date.now() < state.fallbackUntil));
  const provider = useFallback ? fallback : primary;
  if (!provider) {
    throw Object.assign(new Error('IA indisponible : aucun fournisseur configuré'), { kind: 'unavailable' });
  }
  try {
    const res = await provider.client.chat.completions.create({ ...params, model: modelFor(provider, tier) });
    if (provider === primary) state.failures = 0;
    return { message: res.choices[0].message, usage: res.usage, provider: provider.name };
  } catch (err) {
    const kind = classify(err);
    err.kind = kind;
    if (provider === fallback || kind === 'bad_request') throw err;

    // solde ou clé : bascule immédiate ; transient : après AFTER échecs
    state.failures += (kind === 'balance' || kind === 'auth') ? AFTER : 1;
    if (kind === 'balance' || kind === 'auth') {
      alertOnce(`DeepSeek refuse les requêtes (${kind}). Vérifier la clé ou le solde.`);
    }
    if (fallback && allowFallback && state.failures >= AFTER) {
      state.failures = 0;
      state.fallbackUntil = Date.now() + COOLDOWN;
      state.lastSwitchAt = new Date();
      alertOnce('Bascule sur le modèle de secours.');
      return complete(params, { allowFallback, tier });
    }
    throw err;
  }
}

async function chatCompletion({ messages, tools, maxTokens = 800, temperature = 0.85, topP = 0.95, responseFormat = null, allowFallback = true, tier = 'chat' }) {
  const params = { messages, max_tokens: maxTokens, temperature, top_p: topP };
  if (tools?.length) params.tools = tools;
  if (responseFormat) params.response_format = responseFormat;
  const { message, usage, provider } = await complete(params, { allowFallback, tier });
  UsageTracker.record(usage, provider).catch(() => {});
  return { message, provider };
}

/** Appel ponctuel sans historique ni outils. Renvoie le texte ou null. */
async function generateOnce({ system, prompt, allowFallback = true, tier = 'chat' }) {
  if (!enabled) return null;
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: prompt });
  try {
    const { message, provider } = await chatCompletion({ messages, maxTokens: 800, allowFallback, tier });
    return message?.content?.trim() || null;
  } catch (err) {
    logger.warn(`[LLM] generateOnce (${err.kind || err.status || 'err'}) : ${err.message}`);
    return null;
  }
}

/** Sortie JSON structurée. Renvoie l'objet parsé ou null. */
async function generateJSON({ system, prompt, schemaHint, allowFallback = true, tier = 'smart' }) {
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

const enabled = !!(primary || fallback);

/** État courant pour /ai statut. */
function status() {
  return {
    enabled,
    deepseekKey: !!config.ai.deepseekKey,
    geminiKey:   !!config.ai.geminiKey,
    provider:    primary
      ? (fallback && Date.now() < state.fallbackUntil ? 'gemini' : 'deepseek')
      : (fallback ? 'gemini' : null),
    modelChat:   config.ai.models.chat,
    modelSmart:  config.ai.models.smart,
    fallback: {
      configured: !!fallback,
      active:     !!fallback && Date.now() < state.fallbackUntil,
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
