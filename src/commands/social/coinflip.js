const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const UserRepository  = require('../../database/UserRepository');
const CooldownManager = require('../../services/CooldownManager');
const embedBuilder    = require('../../utils/embedBuilder');

const COOLDOWN_MS = 30_000;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('coinflip')
    .setDescription('Pile ou face — parie tes coins (ou joue gratuitement)')
    .addStringOption(o => o.setName('choix').setDescription('Ton pari').setRequired(true)
      .addChoices({ name: '🪙 Face', value: 'face' }, { name: '🦅 Pile', value: 'pile' }))
    .addIntegerOption(o => o.setName('mise').setDescription('Coins à miser (0 = gratuit)').setMinValue(0).setMaxValue(5000).setRequired(false)),

  async execute(interaction) {
    // Cooldown atomique et persistant (30s)
    const cd = await CooldownManager.claimPersistent(`coinflip:${interaction.user.id}`, COOLDOWN_MS);
    if (!cd.ok) {
      const remaining = Math.ceil(cd.remainingMs / 1000);
      return interaction.reply({ embeds: [embedBuilder.error('Cooldown', `Encore **${remaining}s** avant de relancer.`)], flags: MessageFlags.Ephemeral });
    }

    const choix = interaction.options.getString('choix');
    const mise  = interaction.options.getInteger('mise') ?? 0;

    try { await interaction.deferReply(); } catch { return; }

    await UserRepository.findOrCreate(interaction.user.id, interaction.user.username);

    // Débit atomique juste après le defer — spendCoins filtre sur coins >= mise
    if (mise > 0) {
      const spend = await UserRepository.spendCoins(interaction.user.id, mise);
      if (!spend.success) {
        return interaction.editReply({
          embeds: [embedBuilder.error('Fonds insuffisants', `Tu n'as que **${spend.balance ?? 0} 🪙**.`)],
        });
      }
    }

    // Animation de suspense
    const suspense = await interaction.editReply({ content: '🪙 La pièce tourne dans les airs...' });

    await new Promise(r => setTimeout(r, 1500));

    // Résultat aléatoire
    const result  = Math.random() < 0.5 ? 'face' : 'pile';
    const resultLabel = result === 'face' ? '🪙 Face' : '🦅 Pile';
    const win     = choix === result;

    let gainText = '';
    if (mise > 0) {
      if (win) {
        await UserRepository.addCoins(interaction.user.id, mise * 2, interaction.user.username);
        gainText = `\n💰 Tu remportes **+${mise} 🪙** (mise rendue + gain) !`;
      } else {
        gainText = `\n💸 Tu perds **-${mise} 🪙**.`;
      }
    }

    const embed = embedBuilder.base(win ? 0x2ecc71 : 0xe74c3c)
      .setTitle(win ? '✅ Tu as gagné !' : '❌ Tu as perdu !')
      .setDescription([
        `La pièce est tombée sur **${resultLabel}**`,
        `Tu avais choisi **${choix === 'face' ? '🪙 Face' : '🦅 Pile'}**`,
        gainText,
      ].filter(Boolean).join('\n'))
      .setFooter({ text: 'Nexus · Coinflip' });

    await interaction.editReply({ content: null, embeds: [embed] });
  },
};
