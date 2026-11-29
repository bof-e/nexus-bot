const AIConversation = require('./models/AIConversation');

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
    return doc.messages.map(m => ({
      role:    m.role === 'model' ? 'assistant' : 'user',
      content: m.role === 'user' && m.author ? `${m.author} : ${m.content}` : m.content,
    }));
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

    // Garde uniquement les MAX_HISTORY derniers messages
    await AIConversation.findOneAndUpdate(
      { channelId },
      {
        $push: {
          messages: {
            $each: [],
            $slice: -MAX_HISTORY,
          },
        },
      }
    );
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
