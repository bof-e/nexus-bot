const { test } = require('node:test');
const assert = require('node:assert/strict');

const Giveaway = require('../src/database/models/Giveaway');
const giveawayCmd = require('../src/commands/social/giveaway');
const PendingAction = require('../src/database/models/PendingAction');
const ToolRegistry = require('../src/services/ai/ToolRegistry');
const PendingActions = require('../src/services/ai/PendingActions');
const { PermissionFlagsBits } = require('discord.js');
const { isSafeAssignableRole } = require('../src/utils/roleSafety');
const RSSService = require('../src/services/RSSService');
const Suggestion = require('../src/database/models/Suggestion');
const SuggestionRepository = require('../src/database/SuggestionRepository');
const Ticket = require('../src/database/models/Ticket');
const TicketRepository = require('../src/database/TicketRepository');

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

test('roleSafety.isSafeAssignableRole : bloque permissions sensibles et hiérarchie', () => {
  const guild = {
    id: 'g1',
    ownerId: 'owner1',
    members: { me: { roles: { highest: { position: 10 } } } },
  };
  const actor = { id: 'mod1', roles: { highest: { position: 8 } } };

  const adminRole = { id: 'r1', name: 'Admin', managed: false, position: 2, permissions: { has: p => p === PermissionFlagsBits.Administrator } };
  assert.equal(isSafeAssignableRole(adminRole, guild, actor).ok, false);

  const manageRoles = { id: 'r2', name: 'Mod', managed: false, position: 2, permissions: { has: p => p === PermissionFlagsBits.ManageRoles } };
  assert.equal(isSafeAssignableRole(manageRoles, guild, actor).ok, false);

  const tooHigh = { id: 'r3', name: 'High', managed: false, position: 9, permissions: { has: () => false } };
  assert.equal(isSafeAssignableRole(tooHigh, guild, actor).ok, false);

  const safe = { id: 'r4', name: 'Membre', managed: false, position: 3, permissions: { has: () => false } };
  assert.equal(isSafeAssignableRole(safe, guild, actor).ok, true);
});

test('RSSService.normalizeFeedUrl : bloque CGNAT, benchmarking et IPv4-mappée IPv6', () => {
  assert.equal(RSSService.normalizeFeedUrl('http://100.64.0.1/feed').ok, false);
  assert.equal(RSSService.normalizeFeedUrl('http://198.18.0.1/feed').ok, false);
  assert.equal(RSSService.normalizeFeedUrl('http://[::ffff:127.0.0.1]/feed').ok, false);
});

test('SuggestionRepository.vote : filtre status pending et interdit l\'auto-vote', async () => {
  const orig = Suggestion.findOneAndUpdate;
  let capturedFilter = null;
  try {
    Suggestion.findOneAndUpdate = async (filter) => {
      capturedFilter = filter;
      return null;
    };
    const res = await SuggestionRepository.vote('s1', 'u1', 'up');
    assert.equal(res, null);
    assert.equal(capturedFilter.status, 'pending');
    assert.deepEqual(capturedFilter.discordId, { $ne: 'u1' });
  } finally {
    Suggestion.findOneAndUpdate = orig;
  }
});

test('TicketRepository.close : filtre status != closed pour idempotence', async () => {
  const orig = Ticket.findOneAndUpdate;
  let capturedFilter = null;
  try {
    Ticket.findOneAndUpdate = async (filter) => {
      capturedFilter = filter;
      return null;
    };
    const res = await TicketRepository.close('chan1');
    assert.equal(res, null);
    assert.deepEqual(capturedFilter.status, { $ne: 'closed' });
  } finally {
    Ticket.findOneAndUpdate = orig;
  }
});

test('PendingActions.handleButton : bloque double-clic simultané même en mémoire', async () => {
  const origCreate = PendingAction.create;
  const origFindOneAndDelete = PendingAction.findOneAndDelete;
  const origRun = ToolRegistry.run;
  let execCount = 0;

  try {
    PendingAction.create = async () => ({});
    PendingAction.findOneAndDelete = () => ({ lean: async () => ({}) });
    ToolRegistry.run = async () => {
      execCount++;
      await new Promise(r => setTimeout(r, 40));
      return { summary: 'done' };
    };

    const { id } = PendingActions.create({
      tool: { name: 'getProfile', preview: () => '' },
      args: {},
      requesterId: 'u1',
    });

    const replies = [];
    const mkInt = () => ({
      customId: `ai:confirm:${id}`,
      user: { id: 'u1' },
      deferUpdate: async () => {},
      editReply: async (p) => { replies.push(p.content); },
      reply: async (p) => { replies.push(p.content); },
      update: async (p) => { replies.push(p.content); },
    });

    await Promise.all([
      PendingActions.handleButton(mkInt()),
      PendingActions.handleButton(mkInt()),
    ]);

    assert.equal(execCount, 1);
  } finally {
    PendingAction.create = origCreate;
    PendingAction.findOneAndDelete = origFindOneAndDelete;
    ToolRegistry.run = origRun;
  }
});
