const AIUsage = require('../../database/models/AIUsage');
const config  = require('../../../config');
const logger  = require('../../utils/logger');
const { portoNovoDateKey } = require('../../utils/dateTime');

// Tarifs DeepSeek par million de tokens (heures pleines — estimation haute).
// Entrée : 0,30 $ (0,006 $ en cache), sortie : 1,20 $.
const PRICE_INPUT       = 0.30 / 1_000_000;
const PRICE_INPUT_CACHE = 0.006 / 1_000_000;
const PRICE_OUTPUT      = 1.20 / 1_000_000;

function todayKey() {
  return portoNovoDateKey();
}

/**
 * Agrégat quotidien de consommation IA.
 * Une seule écriture par appel via findOneAndUpdate upsert.
 */
class UsageTracker {
  /**
   * Enregistre l'usage d'une réponse chat.completions.
   * provider : 'deepseek' | 'gemini' (le secours n'entame pas le budget).
   */
  async record(usage, provider = 'deepseek', purpose = 'chat') {
    if (!usage) return;
    const input  = usage.prompt_tokens     || 0;
    const output = usage.completion_tokens || 0;
    const cached = usage.prompt_cache_hit_tokens || usage.prompt_tokens_details?.cached_tokens || 0;

    const isFallback = provider === 'gemini' || provider === 'openrouter';
    const inc = {
      requests: provider === 'deepseek' ? 1 : 0,
      fallbackRequests: isFallback ? 1 : 0,
      inputTokens:  provider === 'deepseek' ? input  : 0,
      outputTokens: provider === 'deepseek' ? output : 0,
      cachedTokens: provider === 'deepseek' ? cached : 0,
      estimatedUsd: provider === 'deepseek'
        ? (input - cached) * PRICE_INPUT + cached * PRICE_INPUT_CACHE + output * PRICE_OUTPUT
        : 0,
    };
    // Ventilation par finalité (initiatives, recap, memory…) —Objet souple, pas de schéma strict.
    if (purpose && purpose !== 'chat') {
      inc[`byPurpose.${purpose}`] = 1;
    }

    try {
      const doc = await AIUsage.findOneAndUpdate(
        { date: todayKey() },
        { $inc: inc },
        { upsert: true, new: true }
      ).lean();
      this._budgetCache = {
        at: Date.now(),
        value: (doc?.estimatedUsd ?? 0) >= config.ai.dailyBudgetUsd,
      };
    } catch (e) {
      logger.warn(`[UsageTracker] ${e.message}`);
    }
  }

  async recordEmbeddingCalls(n = 1) {
    try {
      await AIUsage.findOneAndUpdate(
        { date: todayKey() },
        { $inc: { embeddingCalls: n } },
        { upsert: true }
      );
    } catch (e) {
      logger.warn(`[UsageTracker] ${e.message}`);
    }
  }

  /** Document du jour (ou null). */
  async getToday() {
    return AIUsage.findOne({ date: todayKey() }).lean();
  }

  // Budget mis en cache 60 s : le gouverneur appelle isOverBudget() toutes les 2 min.
  async isOverBudget() {
    const now = Date.now();
    if (this._budgetCache && now - this._budgetCache.at < 60_000) {
      return this._budgetCache.value;
    }
    const doc = await this.getToday();
    const value = (doc?.estimatedUsd ?? 0) >= config.ai.dailyBudgetUsd;
    this._budgetCache = { at: now, value };
    return value;
  }

  /** Part du budget déjà consommée par les initiatives aujourd'hui (0..1). */
  async initiativeShare() {
    const doc = await this.getToday();
    const spent = (doc?.byPurpose?.initiative ?? 0);
    const budget = config.ai.dailyBudgetUsd || 1;
    // byPurpose compte des requêtes ; on estime le coût par la moyenne du jour.
    const avg = doc?.requests ? (doc.estimatedUsd / doc.requests) : 0.0004;
    return Math.min(1, (spent * avg) / budget);
  }
}

module.exports = new UsageTracker();
