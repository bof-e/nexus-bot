const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  TIMEZONE,
  portoNovoDateKey,
  portoNovoHour,
  portoNovoDayBounds,
  parseIsoPortoNovo,
} = require('../src/utils/dateTime');

test('TIMEZONE : Africa/Porto-Novo', () => {
  assert.equal(TIMEZONE, 'Africa/Porto-Novo');
});

test('portoNovoDateKey : bascule à minuit local (UTC+1)', () => {
  // 2026-01-15 22:30 UTC = 23:30 à Porto-Novo → même jour
  assert.equal(portoNovoDateKey(new Date('2026-01-15T22:30:00Z')), '2026-01-15');
  // 2026-01-15 23:30 UTC = 00:30 le 16 à Porto-Novo → jour suivant
  assert.equal(portoNovoDateKey(new Date('2026-01-15T23:30:00Z')), '2026-01-16');
});

test('portoNovoHour : heure locale', () => {
  assert.equal(portoNovoHour(new Date('2026-01-15T10:00:00Z')), 11);
  assert.equal(portoNovoHour(new Date('2026-01-15T22:30:00Z')), 23);
});

test('portoNovoDayBounds : 23:00 UTC → 23:00 UTC suivant', () => {
  const { start, end } = portoNovoDayBounds(new Date('2026-06-10T12:00:00Z'));
  assert.equal(start.toISOString(), '2026-06-09T23:00:00.000Z');
  assert.equal(end.toISOString(), '2026-06-10T23:00:00.000Z');
});

test('parseIsoPortoNovo : sans fuseau → interprété +01:00', () => {
  const d = parseIsoPortoNovo('2026-03-01T20:00');
  assert.equal(d.toISOString(), '2026-03-01T19:00:00.000Z');
});

test('parseIsoPortoNovo : avec fuseau explicite respecté', () => {
  const d = parseIsoPortoNovo('2026-03-01T20:00:00Z');
  assert.equal(d.toISOString(), '2026-03-01T20:00:00.000Z');
});

test('parseIsoPortoNovo : date seule → minuit Porto-Novo', () => {
  const d = parseIsoPortoNovo('2026-03-01');
  assert.equal(d.toISOString(), '2026-02-28T23:00:00.000Z');
});
