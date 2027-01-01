const { test } = require('node:test');
const assert = require('node:assert/strict');

const RateLimiter = require('../src/services/ai/RateLimiter');
const ToolRegistry = require('../src/services/ai/ToolRegistry');
const LLMService = require('../src/services/ai/LLMService');
const EmbeddingService = require('../src/services/EmbeddingService');

test('RateLimiter : autorise 2 membres en parallèle par salon, bloque le 3e et le même membre', () => {
  const ch = 'chan-test-1';
  RateLimiter.release(ch);

  assert.equal(RateLimiter.acquire('u1', ch), true);
  assert.equal(RateLimiter.acquire('u1', ch), false, 'même membre bloqué dans le même salon');
  assert.equal(RateLimiter.acquire('u2', ch), true, '2e membre autorisé dans le même salon');
  assert.equal(RateLimiter.acquire('u3', ch), false, '3e membre bloqué au plafond de 2');

  RateLimiter.release(ch, 'u1');
  assert.equal(RateLimiter.acquire('u3', ch), true, 'libération sélective de u1 permet u3');

  RateLimiter.release(ch);
});

test('ToolRegistry.run : rejette outil inconnu, permissions insuffisantes et timeout dépassé', async () => {
  const unknown = await ToolRegistry.run('inexistant_tool', {}, {});
  assert.match(unknown.error, /outil inconnu/);

  const denied = await ToolRegistry.run('suggestWarn', { userId: '1', raison: 'test' }, { member: { permissions: { has: () => false } } });
  assert.match(denied.error, /permissions insuffisantes/);

  // Simuler un outil lent temporaire
  ToolRegistry.tools.set('_slow_test_tool', {
    name: '_slow_test_tool',
    description: 'slow',
    parameters: { type: 'object', properties: {} },
    requiredPermissions: [],
    execute: () => new Promise(resolve => setTimeout(() => resolve({ ok: true }), 200)),
  });
  try {
    const timedOut = await ToolRegistry.run('_slow_test_tool', {}, {}, 30);
    assert.match(timedOut.error, /Délai outil dépassé/);
    assert.ok(ToolRegistry.getStats().timeouts >= 1);
  } finally {
    ToolRegistry.tools.delete('_slow_test_tool');
  }
});

test('LLMService.status : expose les champs de télémétrie et le modèle par défaut', () => {
  const st = LLMService.status();
  assert.ok('lastCallAt' in st);
  assert.ok('lastProvider' in st);
  assert.ok('lastError' in st);
  assert.ok(st.modelChat);
  assert.ok(st.modelSmart);
});

test('EmbeddingService.status : expose état et cache', () => {
  const st = EmbeddingService.status();
  assert.equal(typeof st.enabled, 'boolean');
  assert.equal(typeof st.cacheSize, 'number');
  assert.ok('lastError' in st);
});

test('AgentService.respond : ne sauvegarde pas l\'historique si maxToolRounds échoue', async () => {
  const AgentService = require('../src/services/ai/AgentService');
  const UsageTracker = require('../src/services/ai/UsageTracker');
  const AIConversationRepository = require('../src/database/AIConversationRepository');

  const origOver = UsageTracker.isOverBudget;
  const origGetHist = AIConversationRepository.getHistory;
  const origPush = AIConversationRepository.push;
  const origComplete = LLMService.chatCompletion;

  let pushed = false;
  UsageTracker.isOverBudget = async () => false;
  AIConversationRepository.getHistory = async () => [];
  AIConversationRepository.push = async () => { pushed = true; };
  // Toujours renvoyer un tool_call pour épuiser maxToolRounds
  LLMService.chatCompletion = async () => ({
    provider: 'deepseek',
    message: {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'getProfile', arguments: '{}' } }],
    },
  });

  try {
    const reply = await AgentService.respond({
      channelId: 'ch-agent-test',
      userText: 'Test boucle infinie outils',
      discordId: 'u1',
      author: 'tester',
      ctx: { guild: null, channel: null, member: null },
    });
    assert.match(reply, /Trop de réflexion/);
    assert.equal(pushed, false, 'la réponse d\'erreur ne doit pas polluer l\'historique');
  } finally {
    UsageTracker.isOverBudget = origOver;
    AIConversationRepository.getHistory = origGetHist;
    AIConversationRepository.push = origPush;
    LLMService.chatCompletion = origComplete;
  }
});
