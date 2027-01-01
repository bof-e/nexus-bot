/**
 * randomResponses — Formulations variées et contextuelles pour Nexus.
 *
 * - Anti-répétition en mémoire (_recentByPool) : évite de tirer deux fois de suite
 *   la même réplique dans un même pool.
 * - Sélection contextuelle optionnelle via `vars` (durationSec, streak, level, hourLocal).
 */

const responses = {
  startPlaying: {
    default: [
      '🎮 **{user}** vient de lancer **{game}**.',
      '🕹️ **{user}** est passé sur **{game}** — bonne session.',
      '▶️ **{user}** lance **{game}**.',
      '🎯 **{user}** est en jeu sur **{game}**.',
      '⚡ **{user}** entre en session sur **{game}**.',
      '🔊 **{user}** s\'est posé sur **{game}**.',
      '📡 **{user}** vient d\'ouvrir **{game}**.',
      '👾 **{user}** démarre une session de **{game}**.',
    ],
    lateNight: [
      '🌙 **{user}** lance **{game}** en session nocturne.',
      '🦉 **{user}** est encore debout sur **{game}**.',
      '🌃 Session tardive pour **{user}** sur **{game}**.',
    ],
    'Warframe': [
      '🚀 **{user}** embarque sur **Warframe** — cap sur le Système Origine.',
      '⚙️ **{user}** lance **Warframe**. Bonne chasse aux reliques.',
      '🛸 **{user}** est en orbite sur **Warframe**.',
      '⚔️ **{user}** entre en mission sur **Warframe**.',
      '🌌 **{user}** vient d\'ouvrir **Warframe**.',
    ],
    'Genshin Impact': [
      '🌸 **{user}** retourne à Teyvat sur **Genshin Impact**.',
      '✨ **{user}** lance **Genshin Impact** — bons vœux et bons artefacts.',
      '🗺️ **{user}** est en exploration sur **Genshin Impact**.',
      '⚔️ **{user}** entre en session sur **Genshin Impact**.',
      '🌀 **{user}** vient de se connecter à **Genshin Impact**.',
    ],
    'Honkai: Star Rail': [
      '🚂 **{user}** monte à bord de l\'Astral Express sur **Honkai: Star Rail**.',
      '✨ **{user}** lance **Honkai: Star Rail** — cap sur la prochaine étape.',
      '🌌 **{user}** démarre une session sur **Honkai: Star Rail**.',
      '⚔️ **{user}** est en combat sur **Honkai: Star Rail**.',
    ],
    'Zenless Zone Zero': [
      '📺 **{user}** plonge dans les Néantres sur **Zenless Zone Zero**.',
      '⚡ **{user}** lance **Zenless Zone Zero** — direction New Eridu.',
      '🎧 **{user}** démarre une session sur **Zenless Zone Zero**.',
      '🕹️ **{user}** est connecté sur **Zenless Zone Zero**.',
    ],
    'Wuthering Waves': [
      '🌊 **{user}** rejoint Solaris-3 sur **Wuthering Waves**.',
      '⚡ **{user}** lance **Wuthering Waves** — bon farm d\'Échos.',
      '🗡️ **{user}** démarre une session sur **Wuthering Waves**.',
      '✨ **{user}** est en jeu sur **Wuthering Waves**.',
    ],
    'Rocket League': [
      '🚗 **{user}** entre sur le terrain dans **Rocket League**.',
      '⚽ **{user}** lance **Rocket League** — bons kickoffs.',
      '🚀 **{user}** est en match sur **Rocket League**.',
      '🏆 **{user}** démarre une session ranked sur **Rocket League**.',
    ],
    'Fortnite': [
      '🪂 **{user}** saute du bus sur **Fortnite**.',
      '🏝️ **{user}** lance **Fortnite** — vise le Top 1.',
      '🎯 **{user}** est en partie sur **Fortnite**.',
      '⚡ **{user}** entre sur l\'île de **Fortnite**.',
    ],
    'Call of Duty': [
      '🎯 **{user}** se déploie sur **Call of Duty**.',
      '🪖 **{user}** lance **Call of Duty** — bonne visée.',
      '🔫 **{user}** est en opération sur **Call of Duty**.',
      '📡 **{user}** démarre une session sur **Call of Duty**.',
    ],
    'Valorant': [
      '🎯 **{user}** entre en partie sur **Valorant**.',
      '⚡ **{user}** lance **Valorant** — bons rounds.',
      '🛡️ **{user}** verrouille son agent sur **Valorant**.',
      '🔫 **{user}** démarre une session sur **Valorant**.',
    ],
    'League of Legends': [
      '⚔️ **{user}** entre dans la Faille sur **League of Legends**.',
      '🏰 **{user}** lance **League of Legends** — bon climb.',
      '🛡️ **{user}** est en partie sur **League of Legends**.',
      '⚡ **{user}** démarre une session sur **League of Legends**.',
    ],
  },

  stopPlaying: {
    short: [
      '⏹️ **{user}** a fermé **{game}** après **{duration}** (session express).',
      '⚡ Passage rapide de **{user}** sur **{game}** — **{duration}**.',
      '🛑 **{user}** quitte déjà **{game}** (**{duration}**).',
    ],
    normal: [
      '🛑 **{user}** a quitté **{game}** après **{duration}**.',
      '⏹️ Fin de session pour **{user}** sur **{game}** (**{duration}**).',
      '✅ **{user}** a bouclé sa session sur **{game}** — **{duration}**.',
      '🎮 **{user}** raccroche sur **{game}** après **{duration}**.',
    ],
    marathon: [
      '⏱️ Belle endurance : **{user}** quitte **{game}** après **{duration}** de jeu.',
      '🏅 Longue session terminée pour **{user}** sur **{game}** (**{duration}**).',
      '🔋 **{user}** pose les armes sur **{game}** après **{duration}** d\'affilée.',
    ],
  },

  switchGame: [
    '🔁 **{user}** passe de **{old}** à **{new}**.',
    '🔀 Changement de programme pour **{user}** : **{old}** → **{new}**.',
    '🎮 **{user}** quitte **{old}** et lance **{new}**.',
    '⚡ **{user}** enchaîne sur **{new}** après **{old}**.',
    '🕹️ **{user}** bascule vers **{new}**.',
  ],

  levelUp: {
    early: [
      '✨ **{user}** atteint le **niveau {level}** ({rank}).',
      '⬆️ Progression validée : **{user}** passe **niveau {level}** — rang **{rank}**.',
      '🎯 **{user}** franchit le **niveau {level}** ({rank}).',
    ],
    mid: [
      '🌟 **{user}** monte au **niveau {level}** — rang **{rank}**.',
      '🔥 Belle avancée : **{user}** décroche le **niveau {level}** ({rank}).',
      '⚡ **{user}** atteint le palier **niveau {level}** ({rank}).',
    ],
    high: [
      '🏆 Cap majeur : **{user}** atteint le **niveau {level}** — **{rank}** !',
      '👑 **{user}** s\'installe au **niveau {level}** ({rank}).',
      '💎 Maîtrise confirmée : **{user}** passe **niveau {level}** ({rank}).',
    ],
  },

  dailyClaimed: {
    first: [
      '✅ Bonus quotidien validé, **{user}** : **+{xp} XP** — série lancée (**{streak} jour**).',
      '🌅 Premier palier du jour encaissé par **{user}** (**+{xp} XP** · streak **{streak} j**).',
    ],
    building: [
      '✅ Bonus quotidien réclamé, **{user}** ! **+{xp} XP** — série de **{streak} jours**.',
      '🔥 **{user}** maintient le rythme : **+{xp} XP** (**{streak} jours** d\'affilée).',
      '🎁 Récompense du jour validée pour **{user}** : **+{xp} XP** (**{streak} j**).',
    ],
    solid: [
      '🔥 Régularité solide, **{user}** : **+{xp} XP** et **{streak} jours** de série.',
      '⚡ **{user}** continue sur sa lancée : **+{xp} XP** (**{streak} jours** consécutifs).',
      '🏅 **{streak} jours** d\'assiduité pour **{user}** — **+{xp} XP** ajoutés.',
    ],
    legend: [
      '👑 Série impressionnante de **{streak} jours**, **{user}** ! **+{xp} XP**.',
      '💎 Fidélité exemplaire : **{user}** atteint **{streak} jours** de streak (**+{xp} XP**).',
    ],
  },

  welcome: [
    '👋 Bienvenue parmi nous, **{user}** !',
    '🎮 **{user}** vient de rejoindre le serveur — installe-toi bien.',
    '🚀 Ravi de te voir ici, **{user}** !',
    '✨ Bienvenue **{user}** ! N\'hésite pas à te présenter ou lancer une partie.',
    '🛸 **{user}** a atterri sur le serveur. Bienvenue !',
  ],

  duelWin: [
    '⚔️ **{winner}** remporte le duel face à **{loser}** (**+{xp} XP**).',
    '🏆 Victoire de **{winner}** contre **{loser}** ! **+{xp} XP** en poche.',
    '🎯 **{winner}** prend le dessus sur **{loser}** et gagne **+{xp} XP**.',
    '🔥 **{winner}** s\'impose devant **{loser}** (**+{xp} XP**).',
    '✨ Duel conclu : **{winner}** bat **{loser}** (**+{xp} XP**).',
  ],
};

// Anti-répétition : mémorise les dernières phrases tirées par clé de pool
const _recentByPool = new Map();
const RECENT_KEEP = 3;

function _pickFromPool(poolKey, pool) {
  if (!Array.isArray(pool) || pool.length === 0) return '...';
  if (pool.length === 1) return pool[0];

  const recent = _recentByPool.get(poolKey) || [];
  const candidates = pool.filter(line => !recent.includes(line));
  const usable = candidates.length ? candidates : pool.filter(line => line !== recent[recent.length - 1]);
  const chosen = (usable.length ? usable : pool)[Math.floor(Math.random() * (usable.length ? usable.length : pool.length))];

  const nextRecent = [...recent, chosen].slice(-Math.min(RECENT_KEEP, pool.length - 1));
  _recentByPool.set(poolKey, nextRecent);
  return chosen;
}

function _resolvePool(category, subKey, vars) {
  if (category === 'startPlaying') {
    if (subKey && responses.startPlaying[subKey]) {
      return { key: `startPlaying:${subKey}`, pool: responses.startPlaying[subKey] };
    }
    const hour = typeof vars.hourLocal === 'number' ? vars.hourLocal : null;
    if (hour !== null && hour >= 0 && hour < 5) {
      return { key: 'startPlaying:lateNight', pool: responses.startPlaying.lateNight };
    }
    return { key: 'startPlaying:default', pool: responses.startPlaying.default };
  }

  if (category === 'stopPlaying') {
    const dur = typeof vars.durationSec === 'number' ? vars.durationSec : null;
    if (dur !== null && dur < 15 * 60) return { key: 'stopPlaying:short', pool: responses.stopPlaying.short };
    if (dur !== null && dur >= 3 * 3600) return { key: 'stopPlaying:marathon', pool: responses.stopPlaying.marathon };
    return { key: 'stopPlaying:normal', pool: responses.stopPlaying.normal };
  }

  if (category === 'levelUp') {
    const lvl = Number(vars.level || 0);
    if (lvl >= 25) return { key: 'levelUp:high', pool: responses.levelUp.high };
    if (lvl >= 10) return { key: 'levelUp:mid', pool: responses.levelUp.mid };
    return { key: 'levelUp:early', pool: responses.levelUp.early };
  }

  if (category === 'dailyClaimed') {
    const streak = Number(vars.streak || 0);
    if (streak >= 30) return { key: 'dailyClaimed:legend', pool: responses.dailyClaimed.legend };
    if (streak >= 7) return { key: 'dailyClaimed:solid', pool: responses.dailyClaimed.solid };
    if (streak >= 2) return { key: 'dailyClaimed:building', pool: responses.dailyClaimed.building };
    return { key: 'dailyClaimed:first', pool: responses.dailyClaimed.first };
  }

  if (subKey && responses[category]?.[subKey]) {
    return { key: `${category}:${subKey}`, pool: responses[category][subKey] };
  }
  if (responses[category]?.default) {
    return { key: `${category}:default`, pool: responses[category].default };
  }
  if (Array.isArray(responses[category])) {
    return { key: category, pool: responses[category] };
  }
  return { key: category, pool: null };
}

function get(category, subKey = null, vars = {}) {
  const { key, pool } = _resolvePool(category, subKey, vars);
  if (!pool) return '...';

  let text = _pickFromPool(key, pool);
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined || v === null) continue;
    text = text.replaceAll(`{${k}}`, String(v));
  }
  return text;
}

module.exports = { get, _responses: responses, _resetRecent: () => _recentByPool.clear() };
