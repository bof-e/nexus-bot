const AIUsage = require('../../database/models/AIUsage');
const config  = require('../../../config');
const logger  = require('../../utils/logger');

// Tarifs DeepSeek par million de tokens (heures pleines — estimation haute).
// Entrée : 0,30 $ (0,006 $ en cache), sortie : 1,20 $.
const PRICE_INPUT       = 0.30 / 1_000_000;
const PRICE_INPUT_CACHE = 0.006 / 1_000_000;
const PRICE_OUTPUT      = 1.20 / 1_000_000;

function todayKey() {
  return new Date().toISOString().slice(0, 10);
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
      await AIUsage.findOneAndUpdate(
        { date: todayKey() },
        { $inc: inc },
        { upsert: true }
      );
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

  /** Vrai si le budget quotidien DeepSeek est dépassé. */
  async isOverBudget() {
    const doc = await this.getToday();
    return (doc?.estimatedUsd ?? 0) >= config.ai.dailyBudgetUsd;
  }
}

module.exports = new UsageTracker();
