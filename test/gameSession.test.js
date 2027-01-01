const { test } = require('node:test');
const assert = require('node:assert/strict');

const GameRepository = require('../src/database/GameRepository');
const GameSessionService = require('../src/services/GameSessionService');
const XPService = require('../src/services/XPService');

function fakeClient(members = []) {
  const cache = new Map(members.map(m => [m.id, m]));
  const guild = {
    id: 'g1',
    members: { cache, fetch: async (id) => cache.get(id) || null },
  };
  return { guilds: { cache: new Map([['g1', guild]]) }, guild };
}

function memberWithGame(id, game) {
  return {
    id,
    user: { username: `user-${id}` },
    presence: { activities: game ? [{ type: 0, name: game }] : [] },
  };
}

async function withPatches(patches, fn) {
  const originals = [];
  for (const [obj, key, value] of patches) {
    originals.push([obj, key, obj[key]]);
    obj[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [obj, key, value] of originals) obj[key] = value;
  }
}

test('GameSessionService.computeXp : barème et plafond horaire', () => {
  assert.equal(GameSessionService.computeXp(0), 0);
  assert.equal(GameSessionService.computeXp(60), 5);
  assert.equal(GameSessionService.computeXp(3600), 60);
  assert.equal(GameSessionService.computeXp(7200), 120);
});

test('reconcileOnStartup conserve une session si le joueur joue encore au même jeu', async () => {
  const session = {
    _id: 's1', discordId: 'u1', gameName: 'Genshin Impact',
    sessionStart: 1000, lastSeenAt: 1000,
  };
  let touched = null;
  let closedCalls = 0;
  let startCalls = 0;

  await withPatches([
    [GameRepository, 'getOpenSessions', async () => [session]],
    [GameRepository, 'touchSession', async (id, at) => { touched = { id, at }; }],
    [GameRepository, 'closeSessionById', async () => { closedCalls++; return null; }],
    [GameRepository, 'startSession', async () => { startCalls++; return { session: {}, resumed: false, closed: [] }; }],
  ], async () => {
    const res = await GameSessionService.reconcileOnStartup(fakeClient([memberWithGame('u1', 'Genshin Impact')]));
    assert.equal(res.kept.length, 1);
    assert.equal(res.closed.length, 0);
    assert.equal(touched?.id, 's1');
    assert.equal(closedCalls, 0);
    assert.equal(startCalls, 0);
  });
});

test('reconcileOnStartup clôture une session arrêtée pendant le downtime à lastSeenAt et crédite une fois', async () => {
  const start = 1_000_000;
  const lastSeen = start + 3_600_000;
  const session = {
    _id: 's1', discordId: 'u1', gameName: 'Genshin Impact',
    sessionStart: start, lastSeenAt: lastSeen,
  };
  let closeArgs = null;
  const credited = [];

  await withPatches([
    [GameRepository, 'getOpenSessions', async () => [session]],
    [GameRepository, 'closeSessionById', async (id, endAt) => {
      closeArgs = { id, endAt };
      return { duration: 3600, session: { ...session, sessionStart: null, duration: 3600 } };
    }],
    [GameSessionService, 'creditSession', async (s, opts) => {
      credited.push({ id: s._id, opts });
      return { credited: true };
    }],
  ], async () => {
    const res = await GameSessionService.reconcileOnStartup(fakeClient([memberWithGame('u1', null)]));
    assert.equal(res.kept.length, 0);
    assert.equal(res.closed.length, 1);
    assert.equal(closeArgs.endAt, lastSeen);
    assert.equal(credited.length, 1);
  });
});

test('reconcileOnStartup clôture l’ancien jeu et reprend silencieusement le jeu en cours', async () => {
  const session = {
    _id: 's1', discordId: 'u1', gameName: 'Genshin Impact',
    sessionStart: 1_000_000, lastSeenAt: 2_000_000,
  };
  const startedWith = [];
  const credited = [];

  await withPatches([
    [GameRepository, 'getOpenSessions', async () => [session]],
    [GameRepository, 'closeSessionById', async () => ({
      duration: 1000, session: { ...session, sessionStart: null, duration: 1000 },
    })],
    [GameRepository, 'startSession', async (id, game, now) => {
      startedWith.push({ id, game, now });
      return { session: { _id: 's2', discordId: id, gameName: game }, resumed: false, closed: [] };
    }],
    [GameSessionService, 'creditSession', async (s) => {
      credited.push(s._id);
      return { credited: true };
    }],
  ], async () => {
    const res = await GameSessionService.reconcileOnStartup(fakeClient([memberWithGame('u1', 'Wuthering Waves')]));
    assert.equal(res.closed.length, 1);
    assert.equal(res.kept.length, 1);
    assert.equal(startedWith.length, 1);
    assert.equal(startedWith[0].game, 'Wuthering Waves');
    assert.deepEqual(credited, ['s1']);
  });
});

test('syncActiveSessions : touche le jeu actif, clôture le jeu disparu, ignore les membres inconnus', async () => {
  const nowStart = 1_000_000;
  const lastSeen = nowStart + 600_000;
  const open = [
    { _id: 'match', discordId: 'u1', gameName: 'Genshin Impact', sessionStart: nowStart, lastSeenAt: lastSeen },
    { _id: 'gone', discordId: 'u2', gameName: 'Warframe', sessionStart: nowStart, lastSeenAt: lastSeen },
    { _id: 'unknown', discordId: 'u3', gameName: 'Fortnite', sessionStart: nowStart, lastSeenAt: lastSeen },
  ];
  const touched = [];
  const closed = [];
  const credited = [];

  await withPatches([
    [GameRepository, 'getOpenSessions', async () => open],
    [GameRepository, 'touchSession', async (id, at) => { touched.push({ id, at }); }],
    [GameRepository, 'closeSessionById', async (id, endAt) => {
      closed.push({ id, endAt });
      const src = open.find(s => s._id === id);
      return { duration: 600, session: { ...src, sessionStart: null, duration: 600 } };
    }],
    [GameSessionService, 'creditSession', async (s) => { credited.push(s._id); return { credited: true }; }],
  ], async () => {
    const client = fakeClient([memberWithGame('u1', 'Genshin Impact'), memberWithGame('u2', null)]);
    const res = await GameSessionService.syncActiveSessions(client);
    assert.deepEqual(touched.map(t => t.id), ['match']);
    assert.deepEqual(closed.map(c => c.id), ['gone', 'unknown']);
    assert.equal(closed[0].endAt, lastSeen);
    assert.deepEqual(credited, ['gone', 'unknown']);
    assert.equal(res.touched, 1);
    assert.equal(res.closed, 2);
  });
});

test('creditSession est idempotent : un seul crédit XP par session', async () => {
  const session = { _id: 's1', discordId: 'u1', duration: 3600 };
  let claimCalls = 0;
  let progressCalls = 0;
  let xpCalls = 0;

  await withPatches([
    [GameRepository, 'claimSessionXp', async () => {
      claimCalls++;
      return claimCalls === 1 ? { ...session } : null;
    }],
    [XPService, 'progressMission', async () => { progressCalls++; }],
    [XPService, 'addXP', async () => { xpCalls++; }],
  ], async () => {
    const first = await GameSessionService.creditSession(session, { username: 'u1' });
    const second = await GameSessionService.creditSession(session, { username: 'u1' });
    assert.equal(first.credited, true);
    assert.equal(first.xpEarned, 60);
    assert.equal(second.credited, false);
    assert.equal(progressCalls, 1);
    assert.equal(xpCalls, 1);
  });
});

test('syncActiveSessions : session legacy sans lastSeenAt ne crédite pas tout le downtime', async () => {
  const start = 1_000_000;
  const legacy = {
    _id: 'legacy', discordId: 'u1', gameName: 'Genshin Impact',
    sessionStart: start, playedAt: start,
  };
  let closeArgs = null;

  await withPatches([
    [GameRepository, 'getOpenSessions', async () => [legacy]],
    [GameRepository, 'closeSessionById', async (id, endAt) => {
      closeArgs = { id, endAt };
      return { duration: 0, session: { ...legacy, sessionStart: null, duration: 0 } };
    }],
    [GameSessionService, 'creditSession', async () => ({ credited: true })],
  ], async () => {
    await GameSessionService.syncActiveSessions(fakeClient([memberWithGame('u1', null)]));
    assert.equal(closeArgs.endAt, start);
  });
});

test('creditSession libère la réservation XP si le crédit échoue', async () => {
  const session = { _id: 's1', discordId: 'u1', duration: 3600 };
  let released = 0;

  await withPatches([
    [GameRepository, 'claimSessionXp', async () => ({ ...session })],
    [GameRepository, 'releaseSessionXp', async () => { released++; }],
    [XPService, 'progressMission', async () => {}],
    [XPService, 'addXP', async () => { throw new Error('boom'); }],
  ], async () => {
    const res = await GameSessionService.creditSession(session, { username: 'u1' });
    assert.equal(res.credited, false);
    assert.equal(released, 1);
  });
});
