/**
 * Détecteur « milestone » — famille Reconnaître.
 * Faits marquants publics issus du bus : niveau rond, badge (secret inclus),
 * capture de territoire, série d'assiduité. Pur : aucune écriture, aucun appel réseau.
 */
const NexusBus = require('../../NexusBus');
const { FAMILY_REGISTER } = require('../voice');

function dayBucket(t = Date.now()) { return new Date(t + 3600_000).toISOString().slice(0, 10); }

function mkOccasion({ type, dedupeKey, relevance, facts, targets = {}, timingFit = 0.7 }) {
  return {
    type, family: 'reconnaitre', dedupeKey, relevance, timingFit,
    social: 0.6, // une reconnaissance a une valeur sociale modérée
    targets: { users: [], clanIds: [], channelId: null, ...targets },
    facts,
    candidateActions: [
      { action: type === 'badge.secret' ? 'revealShadow' : 'say', params: {} },
      { action: 'cheer', params: {} },
    ],
    expiresAt: Date.now() + 30 * 60_000,
  };
}

async function evaluate(situation, ctx) {
  const occasions = [];
  const seen = new Set();
  const day = dayBucket();

  for (const evt of NexusBus.recent(40)) {
    const d = evt.data || {};
    const actors = evt.actors || [];

    // NB : niveaux, badges et missions sont déjà annoncés par l'Announcer —
    // le gouverneur ne complète que ce qu'elle ne dit pas (captures, séries).

    if (evt.type === 'territory.captured') {
      const key = `territory.captured:${(evt.clanIds || [])[0] || '?'}:${day}`;
      if (!seen.has(key)) {
        seen.add(key);
        occasions.push(mkOccasion({
          type: 'territory.captured', dedupeKey: key, relevance: 0.7,
          facts: { tag: d.tag || '???', oldTag: d.oldTag || null, clanName: d.clanName || d.name || 'inconnu' },
          targets: { clanIds: evt.clanIds || [] },
        }));
      }
    }

    // Série d'assiduité : mission.completed avec clé streak_*
    if (evt.type === 'mission.completed' && /streak/i.test(d.mission?.key || '')) {
      for (const uid of actors.slice(0, 1)) {
        const key = `streak.long:${uid}:${day}`;
        if (seen.has(key)) continue; seen.add(key);
        occasions.push(mkOccasion({
          type: 'streak.long', dedupeKey: key, relevance: 0.8,
          facts: { userId: uid, days: d.mission?.days || 7 },
          targets: { users: [uid] },
        }));
      }
    }
  }
  return occasions;
}

module.exports = { id: 'milestone', family: 'reconnaitre', cooldownMs: 0, evaluate };
