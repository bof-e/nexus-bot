const { test } = require('node:test');
const assert = require('node:assert/strict');
const RandomEventService = require('../src/services/RandomEventService');

// _quizMatcher : filtre de réponse du quiz flash (normalisation + QCM)

const msg = (content, bot = false) => ({ content, author: { bot } });

test('quizMatcher : réponse exacte insensible à la casse et à la ponctuation', () => {
  const q = { answer: 'Paris' };
  const match = RandomEventService._quizMatcher(q);
  assert.equal(match(msg('paris')), true);
  assert.equal(match(msg('  PARIS ! ')), true);
  assert.equal(match(msg('Londres')), false);
});

test('quizMatcher : accents ignorés', () => {
  const q = { answer: 'École' };
  const match = RandomEventService._quizMatcher(q);
  assert.equal(match(msg('ecole')), true);
});

test('quizMatcher : bots toujours rejetés', () => {
  const match = RandomEventService._quizMatcher({ answer: 'Paris' });
  assert.equal(match(msg('Paris', true)), false);
});

test('quizMatcher : QCM — lettre de la bonne option acceptée', () => {
  const q = { answer: 'Beta', options: ['Alpha', 'Beta', 'Gamma'] };
  const match = RandomEventService._quizMatcher(q);
  assert.equal(match(msg('beta')), true);   // réponse textuelle
  assert.equal(match(msg('B')), true);      // lettre de l'option
  assert.equal(match(msg('A')), false);     // mauvaise lettre
});

test('quizMatcher : préfixe "B)" dans la réponse', () => {
  const q = { answer: 'B) La bonne option' };
  const match = RandomEventService._quizMatcher(q);
  assert.equal(match(msg('b')), true);
});

// _bossSnapshot : instantané persistable de l'état du boss

test('bossSnapshot : Map → objet, bossIndex et hp conservés', () => {
  const ctx = {
    hp: 120,
    attackers: new Map([['u1', 30], ['u2', 15]]),
    names: new Map([['u1', 'Alice']]),
  };
  const snap = RandomEventService._bossSnapshot(ctx, 2);
  assert.equal(snap.bossIndex, 2);
  assert.equal(snap.hp, 120);
  assert.deepEqual(snap.attackers, {
    u1: { dmg: 30, name: 'Alice' },
    u2: { dmg: 15, name: null },
  });
});

test('bossSnapshot : attaquant sans nom → name null', () => {
  const snap = RandomEventService._bossSnapshot(
    { hp: 0, attackers: new Map([['u9', 5]]), names: new Map() }, 0);
  assert.equal(snap.attackers.u9.name, null);
});

test('bossSnapshotForMsg : boss inconnu → index 0 (fallback)', () => {
  const ctx = { boss: { name: 'Inconnu' }, hp: 10, attackers: new Map(), names: new Map() };
  assert.equal(RandomEventService._bossSnapshotForMsg(ctx).bossIndex, 0);
});
