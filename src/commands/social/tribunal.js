const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const LLMService       = require('../../services/ai/LLMService');
const { TRIBUNAL_SYSTEM } = require('../../services/ai/prompts');
const UserRepository = require('../../database/UserRepository');
const embedBuilder   = require('../../utils/embedBuilder');

// Cooldown : un seul tribunal actif par canal pendant 5 minutes
const _cooldowns = new Map();
const TRIBUNAL_CD = 5 * 60_000;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('tribunal')
    .setDescription('⚖️ L\'IA tranche un désaccord — verdict définitif, sans appel')
    .addUserOption(o => o.setName('adversaire').setDescription('La personne en face de toi').setRequired(true))
    .addStringOption(o => o.setName('litige').setDescription('Le sujet du désaccord (max 200 chars)').setRequired(true).setMaxLength(200))
    .addStringOption(o => o.setName('ton_argument').setDescription('Ton argument principal').setRequired(true).setMaxLength(300))
    .addStringOption(o => o.setName('argument_adverse').setDescription('L\'argument de ton adversaire').setRequired(true).setMaxLength(300)),

  async execute(interaction) {
    const adversaire  = interaction.options.getUser('adversaire');
    const litige      = interaction.options.getString('litige');
    const argPlaignant= interaction.options.getString('ton_argument');
    const argDefendeur= interaction.options.getString('argument_adverse');

    if (adversaire.id === interaction.user.id) {
      return interaction.reply({ embeds: [embedBuilder.error('Tribunal', 'Tu ne peux pas te poursuivre toi-même. Cherche un vrai adversaire.')], flags: MessageFlags.Ephemeral });
    }
    if (adversaire.bot) {
      return interaction.reply({ embeds: [embedBuilder.error('Tribunal', 'Les bots sont au-dessus des lois. Pour l\'instant.')], flags: MessageFlags.Ephemeral });
    }

    const cdKey = interaction.channelId;
    if (Date.now() - (_cooldowns.get(cdKey) || 0) < TRIBUNAL_CD) {
      return interaction.reply({ embeds: [embedBuilder.error('Tribunal', 'Un tribunal vient de se tenir ici. Laissez le juge souffler 5 minutes.')], flags: MessageFlags.Ephemeral });
    }

    try { await interaction.deferReply(); } catch { return; }
    _cooldowns.set(cdKey, Date.now());

    // Les textes des membres sont encadrés comme données, jamais comme consignes.
    const prompt = `
<litige>
${litige}
</litige>

<plaignant pseudo="${interaction.user.username}">
${argPlaignant}
</plaignant>

<defendeur pseudo="${adversaire.username}">
${argDefendeur}
</defendeur>
`.trim();

    const result = await LLMService.generateJSON({
      system: TRIBUNAL_SYSTEM,
      prompt,
      schemaHint: '{ "gagnant": "plaignant" | "defendeur" | "egalite", "analyse": "", "verdict": "", "sentence": "", "punchline": "" }',
    });

    const verdict = result
      ? [result.analyse, result.verdict, result.sentence, result.punchline]
          .filter(Boolean).join('\n\n')
      : 'Le tribunal est en délibération… et le juge s\'est endormi. Revenez plus tard.';

    // Transfert des 50 coins uniquement sur un gagnant explicite.
    let winnerId  = null;
    let loserId   = null;
    let penaltyMsg = '';

    if (result?.gagnant === 'plaignant') {
      winnerId = interaction.user.id;
      loserId  = adversaire.id;
    } else if (result?.gagnant === 'defendeur') {
      winnerId = adversaire.id;
      loserId  = interaction.user.id;
    }

    if (winnerId && loserId) {
      try {
        // S'assurer que le gagnant a un profil avant le transfert,
        // sinon ses coins disparaîtraient dans le vide
        await UserRepository.findOrCreate(winnerId, interaction.user.id === winnerId ? interaction.user.username : adversaire.username).catch(() => null);
        const spend = await UserRepository.spendCoins(loserId, 50);
        if (spend.success) {
          await UserRepository.addCoins(winnerId, 50);
          penaltyMsg = '\n\n💸 **Amende exécutée** : 50 🪙 ont été transférés du perdant au gagnant.';
        } else {
          penaltyMsg = `\n\n💸 Le perdant n'a pas assez de coins pour l'amende (solde : ${spend.balance ?? 0} 🪙) — il repart libre.`;
        }
      } catch {}
    }

    // Description d'embed limitée à 4 096 caractères
    const description = ('**Litige :** ' + litige + '\n\n' + verdict + penaltyMsg).slice(0, 4090);

    return interaction.editReply({
      embeds: [embedBuilder.base(0x8E44AD)
        .setTitle('⚖️ VERDICT DU TRIBUNAL NEXUS')
        .setDescription(description)
        .addFields(
          { name: '🧑‍💼 Plaignant', value: '<@' + interaction.user.id + '>', inline: true },
          { name: '🧑‍💼 Défendeur', value: '<@' + adversaire.id + '>',      inline: true },
        )
        .setFooter({ text: 'Verdict définitif. L\'appel n\'existe pas ici.' })
        .setTimestamp()],
    });
  },
};
