const { test } = require('node:test');
const assert = require('node:assert/strict');
const embedBuilder = require('../src/utils/embedBuilder');
const randomResponses = require('../src/utils/randomResponses');

const mockUser = {
  id: '123456',
  username: 'hp0334',
  displayName: 'HP',
  displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png',
};

test('embedBuilder.profile : inclut niveau, économie, top jeux et badges', () => {
  const emb = embedBuilder.profile(
    mockUser,
    { xp: 450, coins: 1200, reputation: 7, dailyStreak: 5, createdAt: Date.now() - 86400_000 },
    { 'Honkai: Star Rail': 7200, Warframe: 3600 },
    [{ emoji: '🏅' }, { emoji: '⚔️' }]
  ).toJSON();

  assert.ok(emb.author?.name.includes('HP'));
  assert.equal(emb.fields.length, 4);
  assert.ok(emb.fields.some(f => f.value.includes('1,200') || f.value.includes('1 200') || f.value.includes('1200')));
  assert.ok(emb.fields.some(f => f.value.includes('Honkai: Star Rail')));
  assert.ok(emb.footer.text.includes('Nexus'));
});

test('embedBuilder.welcome : utilise randomResponses et affiche le compteur de membres', () => {
  const emb = embedBuilder.welcome(mockUser, 42).toJSON();
  assert.ok(emb.title.includes('Bienvenue'));
  assert.ok(emb.description.includes('HP'));
  assert.ok(emb.footer.text.includes('#42'));
  assert.ok(emb.fields.length >= 1);
});

test('embedBuilder.duelChallenge & duelResult : exploitent tous les champs', () => {
  const other = { id: '999', username: 'Rival', displayName: 'Rival' };
  const ch = embedBuilder.duelChallenge(mockUser, other).toJSON();
  assert.ok(ch.description.includes('<@123456>') && ch.description.includes('<@999>'));

  const res = embedBuilder.duelResult(mockUser, other, '🪨 Pierre', '✂️ Ciseaux', 30).toJSON();
  assert.ok(res.title.includes('Duel'));
  assert.equal(res.fields.length, 3);
  assert.ok(res.fields[0].value.includes('🪨 Pierre'));
  assert.ok(res.fields[1].value.includes('✂️ Ciseaux'));
  assert.ok(res.fields[2].value.includes('+30 XP'));
});

test('embedBuilder.quiz & gameUpdate : fields propres et limites respectées', () => {
  const q = embedBuilder.quiz({
    category: 'Honkai: Star Rail',
    rarity: 'Epic',
    difficulty: 'Hard',
    type: 'multiple_choice',
    question: 'Quel chemin suit Kafka ?',
    xp: 30,
  }, embedBuilder.COLORS.gaming, 30).toJSON();
  assert.equal(q.fields.length, 3);
  assert.ok(q.footer.text.includes('QCM'));

  const upd = embedBuilder.gameUpdate('Warframe', 'Hotfix 38.5', 'https://example.com', '• Correction bug').toJSON();
  assert.ok(upd.title.includes('Warframe'));
  assert.ok(upd.description.includes('Hotfix 38.5'));
  assert.ok(upd.description.includes('Correction bug'));
});

test('randomResponses.get : anti-répétition, interpolation et sélection contextuelle', () => {
  randomResponses._resetRecent();

  // Anti-répétition consécutive sur un pool
  let prev = null;
  for (let i = 0; i < 12; i++) {
    const cur = randomResponses.get('startPlaying', 'Honkai: Star Rail', {
      user: 'hp0334',
      game: 'Honkai: Star Rail',
    });
    assert.notEqual(cur, prev, 'ne doit pas répéter deux fois de suite la même réplique');
    assert.ok(!cur.includes('{user}') && !cur.includes('{game}'));
    prev = cur;
  }

  // Contexte durée stopPlaying
  const shortLine = randomResponses.get('stopPlaying', null, { user: 'hp0334', game: 'Valorant', duration: '4m', durationSec: 240 });
  const longLine = randomResponses.get('stopPlaying', null, { user: 'hp0334', game: 'Valorant', duration: '4h 10m', durationSec: 15000 });
  assert.ok(!shortLine.includes('{'));
  assert.ok(!longLine.includes('{'));
  assert.notEqual(shortLine, longLine);

  // Contexte streak dailyClaimed
  const d1 = randomResponses.get('dailyClaimed', null, { user: 'hp0334', xp: 27, streak: 1 });
  const d30 = randomResponses.get('dailyClaimed', null, { user: 'hp0334', xp: 75, streak: 30 });
  assert.ok(d1.includes('27') && d30.includes('30'));
});
