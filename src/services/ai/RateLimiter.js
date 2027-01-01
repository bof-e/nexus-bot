const config = require('../../../config');
const { portoNovoDateKey } = require('../../utils/dateTime');

/**
 * Limitation de débit IA :
 * - cooldown par membre (silencieux)
 * - quota quotidien par membre
 * - concurrence bornée par salon (maxConcurrentPerChannel, défaut 2) + 1 requête simultanée par (salon, membre)
 */
class RateLimiter {
  constructor() {
    this._cooldowns  = new Map(); // userId -> timestamp
    this._daily      = new Map(); // 'YYYY-MM-DD:userId' -> count
    this._inFlight   = new Set(); // `${channelId}:${userId}`
    this._chanCounts = new Map(); // channelId -> active count
    this._dailyNotified = new Set();
  }

  _dayKey() {
    return portoNovoDateKey();
  }

  /**
   * Vérifie si le membre peut déclencher une génération.
   * Retourne { ok: true } ou { ok: false, reason: 'cooldown' | 'daily_limit' }.
   */
  check(userId) {
    const now = Date.now();
    const last = this._cooldowns.get(userId) || 0;
    if (now - last < config.ai.userCooldownSec * 1000) {
      return { ok: false, reason: 'cooldown' };
    }

    const dayKey = `${this._dayKey()}:${userId}`;
    const count = this._daily.get(dayKey) || 0;
    if (count >= config.ai.dailyUserLimit) {
      return { ok: false, reason: 'daily_limit', notified: this._dailyNotified?.has(dayKey) };
    }
    return { ok: true };
  }

  /** Appelé après avoir affiché le message de quota : une seule fois par jour. */
  markDailyNotified(userId) {
    this._dailyNotified = this._dailyNotified || new Set();
    this._dailyNotified.add(`${this._dayKey()}:${userId}`);
  }

  /** Enregistre le début d'une génération autorisée. */
  acquire(userId, channelId) {
    const pairKey = `${channelId}:${userId}`;
    const maxPerChan = Math.max(1, config.ai.maxConcurrentPerChannel || 2);
    const currentChan = this._chanCounts.get(channelId) || 0;
    if (this._inFlight.has(pairKey) || currentChan >= maxPerChan) return false;

    this._inFlight.add(pairKey);
    this._chanCounts.set(channelId, currentChan + 1);
    this._cooldowns.set(userId, Date.now());
    const dayKey = `${this._dayKey()}:${userId}`;
    this._daily.set(dayKey, (this._daily.get(dayKey) || 0) + 1);
    return true;
  }

  /** Vérifie et consomme le quota utilisateur pour les commandes ponctuelles (sans verrou de salon). */
  consumeUserQuota(userId) {
    const res = this.check(userId);
    if (!res.ok) return res;
    this._cooldowns.set(userId, Date.now());
    const dayKey = `${this._dayKey()}:${userId}`;
    this._daily.set(dayKey, (this._daily.get(dayKey) || 0) + 1);
    return { ok: true };
  }

  release(channelId, userId = null) {
    if (userId) {
      const pairKey = `${channelId}:${userId}`;
      if (!this._inFlight.delete(pairKey)) return;
      const next = (this._chanCounts.get(channelId) || 1) - 1;
      if (next <= 0) this._chanCounts.delete(channelId);
      else this._chanCounts.set(channelId, next);
      return;
    }
    // Rétrocompatibilité si release(channelId) est appelé sans userId
    for (const k of this._inFlight) {
      if (k.startsWith(`${channelId}:`)) this._inFlight.delete(k);
    }
    this._chanCounts.delete(channelId);
  }

  /** Message utilisateur quand le quota journalier est atteint. */
  dailyLimitMessage() {
    return "T'as déjà bien abusé de moi aujourd'hui. Reviens demain, noob.";
  }

  /** Nettoyage périodique des anciennes entrées (appelé par le cron horaire). */
  cleanup() {
    const cutoff = Date.now() - 25 * 3600 * 1000;
    for (const [k, ts] of this._cooldowns) {
      if (ts < cutoff) this._cooldowns.delete(k);
    }
    const today = this._dayKey();
    for (const k of this._daily.keys()) {
      if (!k.startsWith(today)) this._daily.delete(k);
    }
    if (this._dailyNotified) {
      for (const k of this._dailyNotified) {
        if (!k.startsWith(today)) this._dailyNotified.delete(k);
      }
    }
  }
}

module.exports = new RateLimiter();
