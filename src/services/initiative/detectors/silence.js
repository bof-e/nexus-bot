/**
 * Détecteur « silence » — famille Réveiller.
 * Ambiance « mort »/« calme » sous la baseline depuis ≥ 45 min,
 * dans un créneau d'habitude animé, avec ≥ 2 membres en ligne/vocal.
 * État interne : quietSince par guilde (remis à zéro dès que ça repart).
 */
const QUIET_MIN = 45;
const quietSince = new Map(); // guildId → ts

async function evaluate(situation, ctx) {
  const { guildId } = ctx;
  const quiet = situation.mood === 'mort' || situation.mood === 'calme';
  const busySlot = situation.baselineRate != null && situation.baselineRate >= 2; // créneau d'habitude animé
  const humans = (situation.authors || 0) + Math.min(situation.voice || 0, 5);

  if (!quiet || !busySlot || humans < 2) {
    quietSince.delete(guildId);
    return [];
  }

  const now = Date.now();
  const since = quietSince.get(guildId) || now;
  quietSince.set(guildId, since);
  if (now - since < QUIET_MIN * 60_000) return [];

  // Déclenche une seule fois par épisode de silence
  quietSince.set(guildId, now + 24 * 3600_000); // re-bloque 24 h

  const day = new Date(now + 3600_000).toISOString().slice(0, 10);
  const hour = String(situation.hourLocal).padStart(2, '0');
  return [{
    type: 'silence.wake', family: 'reveiller',
    dedupeKey: `silence:${guildId}:${day}:${hour}`,
    relevance: 0.65, social: 0.5, timingFit: 0.9,
    targets: {},
    facts: { mood: situation.mood, ratio: situation.ratio, authors: situation.authors, voice: situation.voice },
    candidateActions: [
      { action: 'launchEvent', params: { eventId: 'quiz_flash', occasionType: 'silence.quiz' } },
      { action: 'say', params: { occasionType: 'silence.lfg' } },
      { action: 'callout', params: {} },
    ],
    expiresAt: now + 20 * 60_000,
  }];
}

module.exports = { id: 'silence', family: 'reveiller', cooldownMs: 0, evaluate };
