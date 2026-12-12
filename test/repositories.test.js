const { test } = require('node:test');
const assert = require('node:assert/strict');

const User       = require('../src/database/models/User');
const Setting    = require('../src/database/models/Setting');
const SeasonStat = require('../src/database/models/SeasonStat');
const AIConversation = require('../src/database/models/AIConversation');
const UserRepository       = require('../src/database/UserRepository');
const AIConversationRepository = require('../src/database/AIConversationRepository');
const SeasonRepository     = require('../src/database/SeasonRepository');
const LLMService           = require('../src/services/ai/LLMService');

// ─── Faux modèle User adossé à un Map (filtre $gte/$lte, $inc, $set, upsert) ──

function makeDoc(id, fields = {}) {
  return {
    discordId: id, coins: 0, xp: 0, ...fields,
    save: async function () { return this; },
  };
}

function installUserStore() {
  const store = new Map();
  const seed = (id, fields) => store.set(id, makeDoc(id, fields));

  const matches = (doc, filter = {}) => {
    for (const [k, cond] of Object.entries(filter)) {
      if (k === 'discordId') { if (doc.discordId !== cond) return false; continue; }
      if (cond && typeof cond === 'object') {
        for (const [op, v] of Object.entries(cond)) {
          const cur = doc[k];
          if (op === '$gte' && !(cur >= v)) return false;
          if (op === '$lte' && !(cur <= v)) return false;
          if (op === '$gt'  && !(cur >  v)) return false;
          if (op === '$exists' && (v ? cur === undefined : cur !== undefined)) return false;
        }
      } else if (doc[k] !== cond) return false;
    }
    return true;
  };

  const applyUpdate = (doc, update = {}) => {
    for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v;
    for (const [k, v] of Object.entries(update.$setOnInsert || {})) {
      if (doc[k] === undefined) doc[k] = v;
    }
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
  };

  User.findOne = (filter) => {
    const doc = [...store.values()].find(d => matches(d, filter)) || null;
    const p = Promise.resolve(doc);
    p.select = () => ({ lean: async () => (doc ? { ...doc } : null) });
    return p;
  };
  User.findOneAndUpdate = async (filter, update, opts = {}) => {
    let doc = [...store.values()].find(d => matches(d, filter)) || null;
    if (!doc) {
      if (!opts.upsert) return null;
      doc = makeDoc(filter.discordId);
      store.set(doc.discordId, doc);
    } else if (!matches(doc, filter)) {
      return null; // filtre non satisfait (ex. coins insuffisants)
    }
    const before = { ...doc };
    applyUpdate(doc, update);
    return opts.new === false ? before : { ...doc };
  };
  User.updateOne = async (filter, update) => {
    const doc = [...store.values()].find(d => matches(d, filter));
    if (doc) applyUpdate(doc, update);
    return { modifiedCount: doc ? 1 : 0 };
  };
  User.updateMany = async () => ({ modifiedCount: 0 });
  User.find = () => ({
    select: () => ({
      lean: () => ({
        cursor: async function* () {
          for (const d of store.values()) yield { discordId: d.discordId, username: d.username, xp: d.xp };
        },
      }),
    }),
  });

  return { store, seed };
}

// ─── UserRepository : économie atomique ─────────────────────────────────────

test('spendCoins : solde insuffisant → échec sans débit', async () => {
  const { seed } = installUserStore();
  seed('u1', { coins: 50 });
  const res = await UserRepository.spendCoins('u1', 100);
  assert.equal(res.success, false);
  assert.equal(res.balance, 50);
});

test('spendCoins : débit atomique avec filtre coins >= montant', async () => {
  const { store, seed } = installUserStore();
  seed('u1', { coins: 200 });
  const res = await UserRepository.spendCoins('u1', 75);
  assert.equal(res.success, true);
  assert.equal(res.balance, 125);
  assert.equal(store.get('u1').coins, 125);
});

test('spendCoins : utilisateur inexistant → échec propre', async () => {
  installUserStore();
  const res = await UserRepository.spendCoins('ghost', 10);
  assert.equal(res.success, false);
  assert.equal(res.balance, 0);
});

test('claimDailyIfAvailable : cooldown respecté via lastDaily', async () => {
  const now = Date.now();
  const { seed } = installUserStore();
  seed('u1', { lastDaily: now - 48 * 3600_000 }); // hier → éligible
  seed('u2', { lastDaily: now - 60_000 });       // il y a 1 min → non

  const ok = await UserRepository.claimDailyIfAvailable('u1', now, 24 * 3600_000);
  assert.ok(ok, 'devrait retourner le doc pré-update');
  const ko = await UserRepository.claimDailyIfAvailable('u2', now, 24 * 3600_000);
  assert.equal(ko, null);
});

test('transferCoins : limite quotidienne et taxe', async () => {
  const { store, seed } = installUserStore();
  const today = require('../src/utils/dateTime').portoNovoDateKey();
  seed('sender', { coins: 1000, transferDay: today, transferAmountDay: 1990 });
  seed('recip',  { coins: 0, username: 'Destinataire' });

  // 20 coins > limite restante (10) → refus
  const blocked = await UserRepository.transferCoins('sender', 'recip', 20, 'Destinataire');
  assert.equal(blocked.success, false);
  assert.equal(blocked.reason, 'daily_limit');

  // 10 coins pile dans la limite, taxe 5 % (>= 20 seuil ? non → taxe 0 pour <20)
  const small = await UserRepository.transferCoins('sender', 'recip', 10, 'Destinataire');
  assert.equal(small.success, true);
  assert.equal(small.netAmount, 10);
  assert.equal(small.tax, 0);
  assert.equal(store.get('recip').coins, 10);
});

test('transferCoins : taxe 5 % au-delà de 20 coins', async () => {
  const { store, seed } = installUserStore();
  const today = require('../src/utils/dateTime').portoNovoDateKey();
  seed('sender', { coins: 1000 });
  seed('recip',  { coins: 0, username: 'Destinataire' });

  const res = await UserRepository.transferCoins('sender', 'recip', 100, 'Destinataire');
  assert.equal(res.success, true);
  assert.equal(res.tax, 5);
  assert.equal(res.netAmount, 95);
  assert.equal(store.get('recip').coins, 95);
  // L'expéditeur paie le brut (100) : la taxe de 5 est brûlée, pas reversée
  assert.equal(store.get('sender').coins, 900);
});

// ─── AIConversationRepository : historique borné ────────────────────────────

function installConversationStore() {
  const state = { doc: null };
  LLMService.generateOnce = async () => null; // pas d'appel API en test
  AIConversation.findOne = (filter) => {
    const doc = state.doc && state.doc.channelId === filter.channelId ? state.doc : null;
    const p = Promise.resolve(doc);
    p.select = () => ({ lean: async () => doc });
    return p;
  };
  AIConversation.findOneAndUpdate = async (filter, update) => {
    if (!state.doc) state.doc = { channelId: filter.channelId, messages: [], summary: '' };
    const push = update.$push.messages;
    state.doc.messages.push(...push.$each);
    if (push.$slice) state.doc.messages = state.doc.messages.slice(push.$slice);
    state.doc.updatedAt = update.$set.updatedAt;
    return state.doc;
  };
  return state;
}

test('AIConversation.push : MAX_HISTORY=12 messages conservés', async () => {
  installConversationStore();
  for (let i = 0; i < 7; i++) {
    await AIConversationRepository.push('c1', `q${i}`, `r${i}`, 'Alice');
  }
  const doc = (await AIConversation.findOne({ channelId: 'c1' }));
  assert.equal(doc.messages.length, 12);
  // Les 2 plus anciens messages (q0/r0) ont été évincés
  assert.equal(doc.messages[0].content, 'q1');
  assert.equal(doc.messages.at(-1).role, 'model');
});

test('AIConversation.getHistory : model→assistant, auteur préfixé, résumé en tête', async () => {
  const state = installConversationStore();
  state.doc = {
    channelId: 'c1', summary: 'On parlait de sport',
    messages: [
      { role: 'user',  content: 'salut', author: 'Bob' },
      { role: 'model', content: 'salut !' },
    ],
  };
  const h = await AIConversationRepository.getHistory('c1');
  assert.equal(h.length, 3);
  assert.equal(h[0].role, 'user');
  assert.ok(h[0].content.includes('Résumé des échanges'));
  assert.equal(h[1].role, 'user');
  assert.equal(h[1].content, 'Bob : salut');
  assert.equal(h[2].role, 'assistant');
  assert.equal(h[2].content, 'salut !');
});

// ─── SeasonRepository.endSeason : idempotence ───────────────────────────────

test('endSeason : succès puis second appel rejeté (idempotent)', async () => {
  let seasonVal = '3';
  Setting.findOne = async (filter) =>
    filter.key === 'current_season' ? { value: seasonVal } : null;
  Setting.findOneAndUpdate = async (filter, update) => {
    if (filter.key === 'current_season') { seasonVal = update.$set.value; return { value: seasonVal }; }
    return { value: 'x' };
  };
  Setting.create = async (doc) => doc;
  SeasonStat.find = () => ({ sort: async () => [] });
  SeasonStat.bulkWrite = async () => ({});
  // User déjà stubbé par installUserStore (find/updateMany) — réinstaller pour isoler
  installUserStore();

  const first = await SeasonRepository.endSeason(3);
  assert.equal(first.alreadyEnded, false);
  assert.equal(seasonVal, '4');

  const second = await SeasonRepository.endSeason(3);
  assert.equal(second.alreadyEnded, true);
});

test('endSeason : mauvaise saison → alreadyEnded immédiat', async () => {
  Setting.findOne = async () => ({ value: '7' });
  const res = await SeasonRepository.endSeason(3);
  assert.equal(res.alreadyEnded, true);
  assert.deepEqual(res.podium, []);
});
