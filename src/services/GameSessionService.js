const GameRepository = require('../database/GameRepository');
const UserRepository = require('../database/UserRepository');
const XPService = require('./XPService');
const config = require('../../config');
const logger = require('../utils/logger');

/** Retrouve un membre dans les guildes du bot (cache, puis fetch optionnel). */
async function findMember(client, discordId, { fetch = false } = {}) {
  if (!client?.guilds?.cache) return null;

  for (const guild of client.guilds.cache.values()) {
    const member = guild.members?.cache?.get(discordId);
    if (member) return { guild, member };
  }
  if (!fetch) return null;

  for (const guild of client.guilds.cache.values()) {
    const member = await guild.members?.fetch(discordId).catch(() => null);
    if (member) return { guild, member };
  }
  return null;
}

/** Jeu actuellement affiché dans la présence Discord du membre (type 0 = Playing). */
function currentGameOf(member) {
  const activity = member?.presence?.activities?.find(a => a.type === 0);
  return activity?.name || null;
}

/** XP gagné pour une durée de jeu (même barème que l'ancien presenceUpdate). */
function computeXp(durationSeconds) {
  const duration = Math.max(0, Number(durationSeconds) || 0);
  const rawXP = Math.floor((duration / 60) * config.xp.perMinutePlaying);
  const hoursCap = Math.max(1, Math.ceil(duration / 3600));
  return Math.min(rawXP, config.xp.maxPerHourPlaying * hoursCap);
}

class GameSessionService {
  computeXp(durationSeconds) {
    return computeXp(durationSeconds);
  }

  /**
   * Crédite XP + mission pour une session clôturée, une seule fois
   * (claimSessionXp est atomique : réconciliation et presenceUpdate ne
   * peuvent pas créditer deux fois la même session).
   */
  async creditSession(session, { guild = null, username = null } = {}) {
    if (!session?._id) return { credited: false, xpEarned: 0 };
    const claimed = await GameRepository.claimSessionXp(session._id);
    if (!claimed) return { credited: false, xpEarned: 0 };

    const duration = Math.max(0, Number(claimed.duration) || 0);
    const xpEarned = computeXp(duration);

    if (xpEarned > 0) {
      try {
        let name = username;
        if (!name) {
          const user = await UserRepository.findById(claimed.discordId).catch(() => null);
          name = user?.username || 'Joueur';
        }
        await XPService.progressMission(claimed.discordId, name, 'game_minutes', Math.floor(duration / 60), guild);
        await XPService.addXP(claimed.discordId, name, xpEarned, guild);
      } catch (e) {
        // Ne pas perdre la session ni bloquer l'annonce de fin : on relâche
        // la réservation pour qu'un prochain passage puisse recréditer.
        await GameRepository.releaseSessionXp(claimed._id).catch(() => {});
        logger.error(`[GameSession] Crédit XP impossible pour ${claimed.discordId} : ${e.message}`);
        return { credited: false, xpEarned: 0, duration };
      }
    }

    return { credited: true, xpEarned, duration };
  }

  /**
   * Réconciliation au démarrage :
   * - conserve les sessions encore réellement en cours (aucune remise à 0) ;
   * - clôture les autres avec leur durée réelle et crédite leur XP une fois ;
   * - reprend silencieusement une session pour un jeu lancé pendant le downtime.
   */
  async reconcileOnStartup(client) {
    const open = await GameRepository.getOpenSessions();
    if (!open.length) return { kept: [], closed: [] };

    // Guildes/presences pas encore chargées : ne rien clôturer à l'aveugle,
    // le heartbeat qui tourne chaque minute fera le tri ensuite.
    if (!client?.guilds?.cache?.size) {
      return { kept: open, closed: [] };
    }

    const now = Date.now();
    const kept = [];
    const closed = [];

    const byUser = new Map();
    for (const session of open) {
      if (!byUser.has(session.discordId)) byUser.set(session.discordId, []);
      byUser.get(session.discordId).push(session);
    }

    for (const [discordId, sessions] of byUser) {
      const found = await findMember(client, discordId, { fetch: true });
      const currentGame = currentGameOf(found?.member);
      let keptOne = false;

      // Priorité à la session correspondant au jeu actuellement joué.
      sessions.sort((a, b) => {
        const A = a.gameName === currentGame ? 1 : 0;
        const B = b.gameName === currentGame ? 1 : 0;
        return B - A || a.sessionStart - b.sessionStart;
      });

      for (const session of sessions) {
        if (currentGame && session.gameName === currentGame && !keptOne) {
          await GameRepository.touchSession(session._id, now);
          kept.push({ ...session, lastSeenAt: now });
          keptOne = true;
          continue;
        }

        try {
          // Sessions créées avant l'ajout de lastSeenAt : on retombe sur le
          // dernier instant connu (playedAt = début) pour ne jamais créditer
          // arbitrairement tout le downtime.
          const candidate = session.lastSeenAt || session.playedAt || session.sessionStart;
          const endAt = Math.min(now, Math.max(session.sessionStart, candidate));
          const result = await GameRepository.closeSessionById(session._id, endAt);
          if (!result) continue;

          await this.creditSession(result.session, {
            guild: found?.guild || null,
            username: found?.member?.user?.username || null,
          });
          const sessionObj = typeof result.session.toObject === 'function'
            ? result.session.toObject()
            : result.session;
          closed.push({ ...sessionObj, duration: result.duration });
        } catch (e) {
          logger.warn(`[GameSession] Réconciliation impossible pour ${session._id} : ${e.message}`);
        }
      }

      // Jeu lancé pendant que le bot était hors ligne : reprendre le suivi.
      if (currentGame && !keptOne) {
        try {
          const { session, resumed, closed: extraClosed = [] } = await GameRepository.startSession(discordId, currentGame, now);
          for (const extra of extraClosed) {
            await this.creditSession(extra.session, {
              guild: found?.guild || null,
              username: found?.member?.user?.username || null,
            });
          }
          if (!resumed) {
            const sessionObj = typeof session.toObject === 'function' ? session.toObject() : session;
            kept.push(sessionObj);
          }
        } catch (e) {
          logger.warn(`[GameSession] Reprise silencieuse impossible pour ${discordId} : ${e.message}`);
        }
      }
    }

    return { kept, closed };
  }

  /**
   * Heartbeat périodique : met à jour lastSeenAt des sessions toujours actives
   * et clôt proprement celles dont le joueur n'a plus le jeu affiché.
   */
  async syncActiveSessions(client) {
    const open = await GameRepository.getOpenSessions();
    if (!open.length) return { touched: 0, closed: 0 };

    const now = Date.now();
    let touched = 0;
    let closed = 0;

    for (const session of open) {
      try {
        // Fallback fetch uniquement si le membre n'est pas en cache : couvre
        // un membre qui a quitté le serveur pendant sa session (sinon la
        // session resterait ouverte indéfiniment et gonflerait les récaps).
        const found = await findMember(client, session.discordId, { fetch: true });
        if (found) {
          const currentGame = currentGameOf(found.member);
          if (currentGame === session.gameName) {
            await GameRepository.touchSession(session._id, now);
            touched++;
            continue;
          }
        }

        const fallback = session.playedAt || session.sessionStart;
        const endAt = Math.min(now, Math.max(session.sessionStart, session.lastSeenAt || fallback));
        const result = await GameRepository.closeSessionById(session._id, endAt);
        if (!result) continue;
        await this.creditSession(result.session, {
          guild: found?.guild || null,
          username: found?.member?.user?.username || null,
        });
        closed++;
      } catch (e) {
        logger.warn(`[GameSession] Heartbeat impossible pour ${session._id} : ${e.message}`);
      }
    }

    return { touched, closed };
  }
}

module.exports = new GameSessionService();
