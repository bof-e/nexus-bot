const { test } = require('node:test');
const assert = require('node:assert/strict');

const Giveaway = require('../src/database/models/Giveaway');
const giveawayCmd = require('../src/commands/social/giveaway');
const PendingAction = require('../src/database/models/PendingAction');
const ToolRegistry = require('../src/services/ai/ToolRegistry');
const PendingActions = require('../src/services/ai/PendingActions');

test('giveaway.handleButton : enregistre un nouveau participant sans faux positif', async () => {
  const origFindOneAndUpdate = Giveaway.findOneAndUpdate;
  const origFindOne = Giveaway.findOne;
  let replied = null;

  try {
    Giveaway.findOneAndUpdate = async () => ({
      messageId: 'msg1',
      ended: false,
      participants: ['user1'],
    });
    Giveaway.findOne = () => { throw new Error('ne devrait pas être appelé'); };

    await giveawayCmd.handleButton({
      customId: 'giveaway_join',
      message: { id: 'msg1' },
      user: { id: 'user1' },
      reply: async (payload) => { replied = payload; },
    });

    assert.match(replied.content, /Ta participation a été enregistrée/);
  } finally {
    Giveaway.findOneAndUpdate = origFindOneAndUpdate;
    Giveaway.findOne = origFindOne;
  }
});

test('giveaway.handleButton : signale si déjà inscrit ou terminé', async () => {
  const origFindOneAndUpdate = Giveaway.findOneAndUpdate;
  const origFindOne = Giveaway.findOne;
  let replied = null;

  try {
    Giveaway.findOneAndUpdate = async () => null;
    Giveaway.findOne = () => ({
      select: () => ({
        lean: async () => ({ ended: false }),
      }),
    });

    await giveawayCmd.handleButton({
      customId: 'giveaway_join',
      message: { id: 'msg1' },
      user: { id: 'user1' },
      reply: async (payload) => { replied = payload; },
    });

    assert.match(replied.content, /Tu participes déjà/);
  } finally {
    Giveaway.findOneAndUpdate = origFindOneAndUpdate;
    Giveaway.findOne = origFindOne;
  }
});

test('PendingActions.handleButton : un tiers ne supprime pas une action persistée en base', async () => {
  const origFindOne = PendingAction.findOne;
  const origFindOneAndDelete = PendingAction.findOneAndDelete;
  const origDeleteOne = PendingAction.deleteOne;
  const origRun = ToolRegistry.run;

  let persisted = {
    actionId: 'act12345',
    requesterId: 'owner1',
    entries: [{ toolName: 'getProfile', args: {} }],
    expiresAt: new Date(Date.now() + 60_000),
  };
  let runCalled = false;
  let intruderReply = null;
  let ownerReply = null;

  try {
    PendingAction.findOne = ({ actionId }) => ({
      lean: async () => (persisted && persisted.actionId === actionId ? persisted : null),
    });
    PendingAction.findOneAndDelete = ({ actionId, requesterId }) => ({
      lean: async () => {
        if (persisted && persisted.actionId === actionId && persisted.requesterId === requesterId) {
          const copy = persisted;
          persisted = null;
          return copy;
        }
        return null;
      },
    });
    PendingAction.deleteOne = () => ({ catch: () => {} });
    ToolRegistry.run = async (name) => {
      runCalled = true;
      return { summary: `OK:${name}` };
    };

    // 1. Un tiers clique : refusé, document conservé en base
    await PendingActions.handleButton({
      customId: 'ai:confirm:act12345',
      user: { id: 'intruder2' },
      reply: async (p) => { intruderReply = p; },
    });
    assert.match(intruderReply.content, /Seul l'auteur/);
    assert.ok(persisted, 'le document Mongo doit rester intact');
    assert.equal(runCalled, false);

    // 2. Le vrai demandeur clique : exécuté via ToolRegistry.run et supprimé
    await PendingActions.handleButton({
      customId: 'ai:confirm:act12345',
      user: { id: 'owner1' },
      guild: null,
      channel: null,
      member: null,
      deferUpdate: async () => {},
      editReply: async (p) => { ownerReply = p; },
    });
    assert.equal(runCalled, true);
    assert.equal(persisted, null);
    assert.match(ownerReply.content, /OK:getProfile/);
  } finally {
    PendingAction.findOne = origFindOne;
    PendingAction.findOneAndDelete = origFindOneAndDelete;
    PendingAction.deleteOne = origDeleteOne;
    ToolRegistry.run = origRun;
  }
});
