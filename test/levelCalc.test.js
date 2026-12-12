const { test } = require('node:test');
const assert = require('node:assert/strict');
const { xpForLevel, levelFromXP, xpForNextLevel, progressPercent, progressBar, rankName } = require('../src/utils/levelCalc');

// Formule : XP requis = niveau² × 100 (config/index.js)

test('xpForLevel : carré × 100', () => {
  assert.equal(xpForLevel(0), 0);
  assert.equal(xpForLevel(1), 100);
  assert.equal(xpForLevel(2), 400);
  assert.equal(xpForLevel(10), 10000);
});

test('levelFromXP : paliers exacts', () => {
  assert.equal(levelFromXP(0), 0);
  assert.equal(levelFromXP(99), 0);
  assert.equal(levelFromXP(100), 1);
  assert.equal(levelFromXP(399), 1);
  assert.equal(levelFromXP(400), 2);
  assert.equal(levelFromXP(10000), 10);
});

test('xpForNextLevel : niveau + 1', () => {
  assert.equal(xpForNextLevel(0), 100);
  assert.equal(xpForNextLevel(4), 2500);
});

test('progressPercent : borné 0-100 et cohérent', () => {
  assert.equal(progressPercent(0), 0);
  assert.equal(progressPercent(50), 50);   // niveau 0→1 : 50/100
  assert.equal(progressPercent(100), 0);   // niveau 1 complet → 0% vers niv. 2 ? non : 100-100=0 → palier suivant
  assert.equal(progressPercent(250), 50);  // niv.1 : (250-100)/(400-100)=50%
  assert.ok(progressPercent(999999) <= 100);
});

test('progressBar : longueur fixe', () => {
  assert.equal(progressBar(0).length, 12);
  assert.equal(progressBar(100).length, 12);
  assert.equal(progressBar(50), '██████░░░░░░');
});

test('rankName : paliers de rang', () => {
  assert.match(rankName(0), /Recrue/);
  assert.match(rankName(4), /Recrue/);
  assert.match(rankName(5), /Rookie/);
  assert.match(rankName(14), /Rookie/);
  assert.match(rankName(15), /Vétéran/);
  assert.match(rankName(29), /Vétéran/);
  assert.match(rankName(30), /Légende/);
});
