const LFGRepository = require('../database/LFGRepository');
const embedBuilder  = require('../utils/embedBuilder');
const { lfgEmbed, lfgRow } = require('../utils/lfgView');

/**
 * Logique LFG partagée entre /lfg creer et l'outil IA createLFG.
 * createPost envoie le message et renvoie { post, message }.
 */
class LFGService {
  async createPost({ channel, discordId, game, description = '', slots = 4, durationH = 3 }) {
    const existing = await LFGRepository.getUserActive(discordId);
    if (existing) {
      return { error: 'existing', message: 'Ce membre a déjà un LFG ouvert.' };
    }
    const post = await LFGRepository.create(discordId, game, description, slots, durationH);
    const message = await channel.send({ embeds: [lfgEmbed(post)], components: [lfgRow(post._id.toString(), false)] });
    await LFGRepository.setMessage(post._id, message.id, channel.id);
    return { post, message };
  }
}

module.exports = new LFGService();
