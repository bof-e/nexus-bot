const AIConversation = require('./models/AIConversation');
const LLMService = require('../services/ai/LLMService');
const logger = require('../utils/logger');

const MAX_HISTORY = 12; // messages conservés par canal (6 échanges)

class AIConversationRepository {
  /**
   * Récupère l'historique d'un canal au format OpenAI :
   * [{ role: 'user' | 'assistant', content }].
   * 'model' est converti en 'assistant' à la lecture ; le schéma garde
   * l'enum ['user', 'model'] pour compatibilité avec les documents existants.
   * Les tours 'user' sont préfixés du pseudo de l'auteur (salon partagé).
   */
  async getHistory(channelId) {
    const doc = await AIConversation.findOne({ channelId });
    if (!doc) return [];
    const out = doc.messages.map(m => ({
      role:    m.role === 'model' ? 'assistant' : 'user',
      content: m.role === 'user' && m.author ? `${m.author} : ${m.content}` : m.content,
    }));
    // Le résumé des échanges évincés est placé en tête du contexte
    if (doc.summary) {
      out.unshift({ role: 'user', content: `[Résumé des échanges précédents dans ce salon] ${doc.summary}` });
    }
    return out;
  }

  /**
   * Ajoute un échange (user + model) et tronque si nécessaire.
   * L'écriture garde le rôle 'model' (inchangé en base).
   */
  async push(channelId, userText, modelText, author = null) {
    const newMessages = [
      { role: 'user',  content: userText,  author: author || undefined },
      { role: 'model', content: modelText },
    ];

    await AIConversation.findOneAndUpdate(
      { channelId },
      {
        $push:  { messages: { $each: newMessages } },
        $set:   { updatedAt: new Date() },
      },
      { upsert: true }
    );

    // Garde uniquement les MAX_HISTORY derniers messages.
    // Le résumé n'est recalculé que lorsqu'au moins MAX_HISTORY messages
    // ont été évincés (~toutes les 6 échanges) — sinon on ferait un appel
    // LLM à chaque message, ce qui doublerait presque la facture.
    const before = await AIConversation.findOne({ channelId }).select('messages summary').lean();
    const oldMsgs = before?.messages || [];
    const combined = [...oldMsgs, ...newMessages];
    const evictedCount = Math.max(0, combined.length - MAX_HISTORY);
    const evicted = evictedCount >= MAX_HISTORY ? combined.slice(0, evictedCount) : null;

    await AIConversation.findOneAndUpdate(
      { channelId },
      {
        $set: {
          messages: combined.slice(-MAX_HISTORY),
          updatedAt: new Date(),
          ...(evicted ? {} : {}),
        },
      },
      { upsert: true }
    );

    if (evicted) {
      this._summarizeEvicted(channelId, evicted, before?.summary || '')
        .catch(() => {});
    }
  }

  /** Résume en 2 phrases les messages évincés par la troncature. */
  async _summarizeEvicted(channelId, evicted, previousSummary) {
    const text = evicted.map(m => `${m.role === 'user' ? (m.author || 'user') : 'Nexus'}: ${m.content}`).join('\n').slice(0, 6000);
    if (!text.trim()) return;
    const summary = await LLMService.generateOnce({
      system: 'Résume en 2 phrases maximum les échanges Discord suivants (français, ton neutre). Inclus le résumé précédent si fourni.',
      prompt: (previousSummary ? `Résumé précédent : ${previousSummary}\n\n` : '') + `Échanges évincés :\n${text}`,
      allowFallback: false,
      tier: 'chat',
    });
    if (summary) {
      await AIConversation.updateOne({ channelId }, { $set: { summary: summary.slice(0, 500) } });
    }
  }

  /**
   * Remet l'historique d'un canal à zéro.
   */
  async clear(channelId) {
    await AIConversation.deleteOne({ channelId });
  }

  /**
   * Supprime tous les historiques du bot (nettoyage global).
   */
  async clearAll() {
    return AIConversation.deleteMany({});
  }
}

module.exports = new AIConversationRepository();
