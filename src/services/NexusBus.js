/**
 * NexusBus — bus d'événements interne, observationnel.
 * Les producteurs publient des FAITS ; les abonnés réagissent.
 * Le bus ne sert jamais à payer/débiter : try/catch par abonné,
 * aucun retour de valeur, pas de file ni de persistance.
 */
const { EventEmitter } = require('events');
const logger = require('../utils/logger');

// Historique court des derniers faits (pour PulseService.situation / lastFacts)
const RECENT_MAX = 30;
const recentEvents = [];

const TYPES = new Set([
  'xp.gained', 'level.up', 'badge.awarded', 'mission.completed',
  'duel.finished', 'quiz.answered', 'clan.xp', 'territory.captured',
  'voice.joined', 'voice.left', 'game.started', 'game.stopped',
  'message.activity', 'event.finished',
  'lfg.created', 'lfg.filled', 'lfg.expired',
  'giveaway.ended', 'season.ended', 'patch.indexed',
]);

class NexusBus extends EventEmitter {
  /**
   * @param {string} type  type connu (TYPES)
   * @param {object} payload { guildId, actors:[ids], clanIds:[], channelId, data:{} }
   */
  publish(type, payload = {}) {
    if (!TYPES.has(type)) {
      logger.warn(`[Bus] type inconnu ignoré : ${type}`);
      return;
    }
    const evt = {
      type,
      at: Date.now(),
      guildId: payload.guildId || null,
      actors: Array.isArray(payload.actors) ? payload.actors : [],
      clanIds: Array.isArray(payload.clanIds) ? payload.clanIds : [],
      channelId: payload.channelId || null,
      data: payload.data || {},
    };
    recentEvents.push(evt);
    if (recentEvents.length > RECENT_MAX) recentEvents.splice(0, recentEvents.length - RECENT_MAX);
    const subs = [...this.listeners(type), ...this.listeners('any')];
    for (const fn of subs) {
      try {
        const r = fn(evt);
        if (r && typeof r.catch === 'function') r.catch(e => logger.warn(`[Bus] ${type} async : ${e.message}`));
      } catch (e) {
        logger.warn(`[Bus] abonné ${type} en erreur : ${e.message}`);
      }
    }
  }

  /** Les N derniers faits publiés (plus récent en dernier). */
  recent(limit = 10) {
    return recentEvents.slice(-limit);
  }
}

module.exports = new NexusBus();
