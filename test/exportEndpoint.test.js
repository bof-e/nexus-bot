const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');

const config = require('../config');
const { startServer } = require('../src/server');

const KEY = 'test-export-key';

function makeFakeDb(collections) {
  const closed = [];
  const db = {
    databaseName: 'nexus_test',
    listCollections: () => ({
      toArray: async () => Object.keys(collections).map(name => ({ name })),
    }),
    collection: (name) => ({
      find: () => ({
        async *[Symbol.asyncIterator]() {
          const def = collections[name] || {};
          for (const doc of def.docs || []) {
            if (def.gate) await def.gate;
            yield doc;
          }
        },
        close: async () => { closed.push(name); },
      }),
    }),
  };
  return { db, closed };
}

async function withServer(db, fn) {
  const prevPort = config.port;
  const prevKey = process.env.ADMIN_API_KEY;
  const prevDb = mongoose.connection.db;

  config.port = 0;
  process.env.ADMIN_API_KEY = KEY;
  if (db) mongoose.connection.db = db;
  else delete mongoose.connection.db;

  const server = startServer({ isReady: () => true, guilds: { cache: new Map() } });
  try {
    await new Promise((resolve, reject) => {
      if (server.listening) return resolve();
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const { port } = server.address();
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    config.port = prevPort;
    if (prevKey === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = prevKey;
    if (prevDb === undefined) delete mongoose.connection.db;
    else mongoose.connection.db = prevDb;
  }
}

test('/api/export : refuse sans clé admin valide', async () => {
  await withServer(null, async (base) => {
    const without = await fetch(`${base}/api/export`);
    assert.equal(without.status, 401);

    const wrong = await fetch(`${base}/api/export`, { headers: { Authorization: 'mauvaise-cle' } });
    assert.equal(wrong.status, 401);
  });
});

test('/api/export : exporte un JSON valide, trié, sans collections système, puis applique le cooldown', async () => {
  const { db, closed } = makeFakeDb({
    'system.views': { docs: [{ _id: 'ignored' }] },
    users: { docs: [{ _id: 'u1', name: 'Alice', coins: 42 }] },
    clans: { docs: [{ _id: 'c1', tag: 'NX' }] },
  });

  await withServer(db, async (base) => {
    const res = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="nexus-export-.*\.json"$/);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    const body = await res.json();
    assert.equal(body.database, 'nexus_test');
    assert.ok(body.exportedAt);
    assert.deepEqual(Object.keys(body.collections), ['clans', 'users']);
    assert.deepEqual(body.collections.users, [{ _id: 'u1', name: 'Alice', coins: 42 }]);
    assert.deepEqual(closed, ['clans', 'users']);

    const second = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(second.status, 429);
    assert.match((await second.json()).error, /récemment/);
  });
});

test('/api/export : un seul export à la fois (verrou en cours)', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { db, closed } = makeFakeDb({ users: { docs: [{ _id: 'u1' }], gate } });

  await withServer(db, async (base) => {
    const firstPromise = fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    const first = await firstPromise;
    assert.equal(first.status, 200);

    const concurrent = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(concurrent.status, 429);
    assert.match((await concurrent.json()).error, /déjà en cours/);

    release();
    const body = await first.json();
    assert.deepEqual(body.collections.users, [{ _id: 'u1' }]);
    assert.deepEqual(closed, ['users']);
  });
});

test('/api/export : erreur avant stream → 500 JSON sans en-tête de téléchargement', async () => {
  const db = {
    databaseName: 'nexus_test',
    listCollections: () => ({
      toArray: async () => { throw new Error('db down'); },
    }),
    collection: () => { throw new Error('ne devrait pas être appelé'); },
  };

  await withServer(db, async (base) => {
    const res = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get('content-disposition'), null);
    assert.deepEqual(await res.json(), { error: 'Erreur interne' });
  });
});

test('/api/export : déconnexion du client en cours de stream → curseur fermé et verrou libéré', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { db, closed } = makeFakeDb({ users: { docs: [{ _id: 'u1' }], gate } });

  await withServer(db, async (base) => {
    await new Promise((resolve, reject) => {
      const req = http.get(`${base}/api/export`, { headers: { Authorization: KEY } }, (res) => {
        assert.equal(res.statusCode, 200);
        res.once('data', () => { req.destroy(); resolve(); });
        res.resume();
      });
      req.on('error', () => {}); // socket volontairement coupé
      setTimeout(() => reject(new Error('timeout attente premier chunk')), 2000).unref();
    });
    release();

    for (let i = 0; i < 50 && !closed.length; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(closed, ['users']);

    let lastError = '';
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      const next = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
      assert.equal(next.status, 429);
      lastError = (await next.json()).error;
      if (/récemment/.test(lastError)) break;
    }
    assert.match(lastError, /récemment/);
  });
});

test('/api/export : erreur en cours de stream → curseur fermé et verrou libéré', async () => {
  const badDoc = {};
  Object.defineProperty(badDoc, 'boom', {
    enumerable: true,
    get() { throw new Error('sérialisation impossible'); },
  });
  const { db, closed } = makeFakeDb({
    users: { docs: [{ _id: 'u1' }, badDoc] },
  });

  await withServer(db, async (base) => {
    const res = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(res.status, 200);
    await assert.rejects(() => res.text());

    await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(closed, ['users']);

    const next = await fetch(`${base}/api/export`, { headers: { Authorization: KEY } });
    assert.equal(next.status, 429);
    assert.match((await next.json()).error, /récemment/);
  });
});
