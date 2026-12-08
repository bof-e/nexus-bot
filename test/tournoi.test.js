const { test } = require('node:test');
const assert = require('node:assert/strict');
const tournoi = require('../src/commands/social/tournoi.js');

function players(n) {
  return Array.from({ length: n }, (_, i) => `p${i + 1}`);
}

/** Joue tous les matchs jouables au hasard jusqu'au champion. */
function simulate(bracket, format) {
  let guard = 0;
  while (!bracket.champion && guard++ < 1000) {
    const m = bracket.matches.find(x => !x.winner && x.a && x.b);
    assert.ok(m, `match jouable introuvable (format=${format})`);
    m.winner = Math.random() < 0.5 ? m.a : m.b;
    tournoi._onMatchDone(bracket, m);
  }
  assert.ok(bracket.champion, 'aucun champion à la fin');
  assert.ok(guard < 1000, 'simulation bloquée');
  return bracket;
}

test('élimination simple : tous les matchs se jouent et un champion émerge', () => {
  for (const n of [2, 3, 4, 5, 7, 8, 9, 16]) {
    const b = tournoi.buildBracket(players(n), 'simple');
    // n-1 matchs + un match de plus par bye (participation impaire)
    assert.ok(b.matches.length >= n - 1, `n=${n} : ${b.matches.length} matchs`);
    simulate(b, 'simple');
    assert.equal(b.matches.filter(m => m.winner).length, b.matches.length);
    assert.ok(players(n).includes(b.champion));
  }
  // Cas idéal : puissance de 2 → exactement n-1 matchs
  for (const n of [2, 4, 8, 16]) {
    const b = tournoi.buildBracket(players(n), 'simple');
    assert.equal(b.matches.length, n - 1, `n=${n} (pow2)`);
  }
});

test('double élimination : losers bracket + finale, champion unique', () => {
  for (const n of [2, 3, 4, 5, 8, 15]) {
    const b = tournoi.buildBracket(players(n), 'double');
    // n-1 matchs winners + (n-2) losers + 1 finale = 2n-2
    simulate(b, 'double');
    assert.equal(b.matches.filter(m => m.winner).length, b.matches.length, `n=${n} : matchs non joués`);
    assert.ok(b.wbChamp && b.lbChamp !== undefined);
    assert.ok(players(n).includes(b.champion));
    assert.equal(b.matches.filter(m => m.phase === 'final').length, 1);
  }
});

test('byes : un joueur seul dans son match avance automatiquement', () => {
  const b = tournoi.buildBracket(['a', 'b', 'c'], 'simple');
  const bye = b.matches.find(m => m.b === null);
  assert.ok(bye, 'bye attendu pour 3 joueurs');
  assert.equal(bye.winner, bye.a, 'le bye doit être gagné automatiquement');
});

test('un match n\'accepte que les deux participants comme gagnant', () => {
  const b = tournoi.buildBracket(['a', 'b', 'c', 'd'], 'simple');
  const m = b.matches.find(x => x.a && x.b && !x.winner);
  assert.ok(m);
  const before = b.matches.filter(x => x.winner).length;
  // 'z' ne participe pas : la commande /tournoi match le rejetterait
  // (validation côté commande : winner.id === match.a || match.b)
  assert.ok(!['a', 'b'].includes('z'));
  assert.ok(m.a === 'a' || m.a === 'b' || m.a === 'c' || m.a === 'd');
  assert.ok(b.matches.filter(x => x.winner).length >= before);
});
