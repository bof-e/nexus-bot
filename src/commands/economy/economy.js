const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const UserRepository = require('../../database/UserRepository');
const embedBuilder = require('../../utils/embedBuilder');
const randomResponses = require('../../utils/randomResponses');
const CooldownManager = require('../../services/CooldownManager');

const WORK_SCENARIOS = [
  "Tu as streamé ta partie de Valorant toute la nuit. Tes viewers t'ont envoyé des dons !",
  "Tu as fini premier d'un tournoi local sur Smash Bros. Félicitations pour le cashprize !",
  "Tu as aidé un nouveau joueur sur Elden Ring à battre un boss difficile. Il t'a récompensé avec des ressources précieuses.",
  "Tu as trouvé un bug critique dans le dernier patch de Warframe. Les développeurs t'ont envoyé une prime.",
  "Tu as vendu tes items rares sur le marché de l'ombre de Night City.",
  "Ton guide sur les builds de Genshin Impact est devenu viral. Les revenus publicitaires tombent !",
  "Tu as carry ton équipe sur League of Legends jusqu'à la victoire. Le sponsor t'offre un bonus.",
  "Tu as miné des minerais rares dans les astéroïdes de Star Citizen pendant des heures."
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('economie')
    .setDescription('Commandes d\'économie (travail, virement)')
    .addSubcommand(sub =>
      sub.setName('work')
        .setDescription('Travailles pour gagner quelques coins (cooldown 1h)')
    )
    .addSubcommand(sub =>
      sub.setName('virement')
        .setDescription('Transférer des coins à un autre membre')
        .addUserOption(opt => opt.setName('membre').setDescription('Destinataire').setRequired(true))
        .addIntegerOption(opt => opt.setName('montant').setDescription('Nombre de coins').setMinValue(1).setRequired(true))
    ),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    // ── /economie work ──────────────────────────────────────────────────────
    if (sub === 'work') {
      const now = Date.now();
      const cooldownMs = 3600_000;
      await UserRepository.findOrCreate(interaction.user.id, interaction.user.username);
      const claimed = await UserRepository.claimWorkCooldown(interaction.user.id, now, cooldownMs);
      if (!claimed) {
        const user = await UserRepository.findById(interaction.user.id);
        const mins = Math.ceil(Math.max(0, cooldownMs - (now - (user?.lastWork || now))) / 60_000);
        return interaction.reply({
          content: `⏳ Tu es fatigué ! Reviens travailler dans **${mins}** minute(s).`,
          flags: MessageFlags.Ephemeral
        });
      }

      const amount = Math.floor(Math.random() * (150 - 50 + 1)) + 50; // 50-150 coins
      const scenario = WORK_SCENARIOS[Math.floor(Math.random() * WORK_SCENARIOS.length)];

      await UserRepository.addCoins(interaction.user.id, amount, interaction.user.username);

      const embed = embedBuilder.base(0x2ECC71)
        .setTitle('💼 Travail terminé')
        .setDescription(`${scenario}\n\n💰 Tu as gagné **${amount} coins** !`)
        .setFooter({ text: 'Nexus Economy' });

      return interaction.reply({ embeds: [embed] });
    }

    // ── /economie virement ──────────────────────────────────────────────────
    if (sub === 'virement') {
      const target = interaction.options.getUser('membre');
      const amount = interaction.options.getInteger('montant');

      if (target.id === interaction.user.id) {
        return interaction.reply({ content: '❌ Tu ne peux pas te faire un virement à toi-même. Ce n\'est pas de la magie.', flags: MessageFlags.Ephemeral });
      }
      if (target.bot) {
        return interaction.reply({ content: '❌ Les bots n\'ont pas de compte bancaire. Ils préfèrent l\'électricité.', flags: MessageFlags.Ephemeral });
      }

      await UserRepository.findOrCreate(interaction.user.id, interaction.user.username);
      const result = await UserRepository.transferCoins(interaction.user.id, target.id, amount, target.username);
      if (!result.success) {
        if (result.reason === 'daily_limit') {
          return interaction.reply({
            content: `❌ Plafond quotidien de virement atteint (**${result.dailyLimit} 🪙/jour**). Il te reste **${result.remainingLimit} 🪙** transférable(s) aujourd'hui.`,
            flags: MessageFlags.Ephemeral,
          });
        }
        if (result.error) {
          return interaction.reply({ content: '❌ Le virement a échoué ; tes coins ont été recrédités.', flags: MessageFlags.Ephemeral });
        }
        return interaction.reply({ content: `❌ Tu n'as pas assez de coins ! Solde actuel : **${result.balance} 🪙**`, flags: MessageFlags.Ephemeral });
      }


      const embed = embedBuilder.base(0xF1C40F)
        .setTitle('💸 Virement effectué')
        .setDescription(
          `Tu as envoyé **${amount} coins** à <@${target.id}>` +
          (result.tax ? ` (**${result.netAmount} 🪙** reçus après taxe de **${result.tax} 🪙**).` : '.')
        )
        .addFields(
          { name: 'De', value: `<@${interaction.user.id}>`, inline: true },
          { name: 'À', value: `<@${target.id}>`, inline: true },
          { name: 'Reçu', value: `${result.netAmount} 🪙`, inline: true }
        )
        .setTimestamp();

      return interaction.reply({ embeds: [embed] });
    }
  },
};
