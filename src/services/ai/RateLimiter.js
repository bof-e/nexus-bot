const config = require('../../../config');
const { portoNovoDateKey } = require('../../utils/dateTime');

/**
 * Limitation de débit IA :
 * - cooldown par membre (silencieux)
 * - quota quotidien par membre
 * - une seule génération en cours par salon
 */
class RateLimiter {
  constructor() {
    this._cooldowns  = new Map(); // userId -> timestamp
    this._daily      = new Map(); // 'YYYY-MM-DD:userId' -> count
    this._channels   = new Set(); // channelIds avec une génération en cours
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
    if (this._channels.has(channelId)) return false;
    this._channels.add(channelId);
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

  release(channelId) {
    this._channels.delete(channelId);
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
