const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const crypto            = require('crypto');
const LLMService        = require('../../services/ai/LLMService');
const { TRIBUNAL_SYSTEM } = require('../../services/ai/prompts');
const UserRepository    = require('../../database/UserRepository');
const embedBuilder      = require('../../utils/embedBuilder');
const logger            = require('../../utils/logger');

// Cooldown : un seul tribunal actif par canal pendant 5 minutes
const _cooldowns = new Map();
const TRIBUNAL_CD = 5 * 60_000;
// Procès en attente d'acceptation du défendeur (TTL 2 min)
const _pending = new Map(); // token -> { ...case, expiresAt }
const ACCEPT_TTL = 2 * 60_000;

function caseEmbed(interaction, adversaire, litige, argPlaignant, argDefendeur) {
  return embedBuilder.base(0x8E44AD)
    .setTitle('⚖️ PROCÈS INTENTÉ')
    .setDescription(
      `**Plaignant :** <@${interaction.user.id}>\n**Défendeur :** <@${adversaire.id}>\n\n` +
      `**Litige :** ${litige}\n\n` +
      `**Argument du plaignant :** ${argPlaignant}\n\n` +
      `**Argument du défendeur :** ${argDefendeur}\n\n` +
      `*Le défendeur doit accepter le procès pour que le tribunal siège. 50 🪙 en jeu.*`
    )
    .setTimestamp();
}

async function runTrial(interaction, token) {
  const c = _pending.get(token);
  if (!c) return;
  _pending.delete(token);

  // Contexte de rivalité : Nexus personalize le verdict si les deux se sont déjà affrontés
  let rivalryContext = '';
  const guildId = interaction.guild?.id || c.guildId;
  try {
    const Features = require('../../services/ai/Features');
    if (guildId && await Features.isEnabled('rivalites')) {
      const RivalryService = require('../../services/RivalryService');
      const r = await RivalryService.getRivalry(guildId, c.plaignantId, c.defendeurId).catch(() => null);
      if (r && r.encounters > 0 && !r.optOut.includes(c.plaignantId) && !r.optOut.includes(c.defendeurId)) {
        const meWins = r.userA === c.plaignantId ? r.winsA : r.winsB;
        rivalryContext = `\n\nRIVALITÉ : ces deux joueurs se sont affrontés ${r.encounters} fois (${meWins} victoires du plaignant). Pimente le verdict avec cette histoire.`;
      }
    }
  } catch {}

  try { await interaction.update({ content: '⚖️ Le tribunal délibère…', embeds: [], components: [] }); } catch {}

  // Les textes des membres sont encadrés comme données, jamais comme consignes.
  const prompt = `
<litige>
${c.litige}
</litige>

<plaignant pseudo="${c.plaignantName}">
${c.argPlaignant}
</plaignant>

<defendeur pseudo="${c.defendeurName}">
${c.argDefendeur}
</defendeur>
`.trim();

  const result = await LLMService.generateJSON({
    system: TRIBUNAL_SYSTEM + rivalryContext,
    prompt,
    schemaHint: '{ "gagnant": "plaignant" | "defendeur" | "egalite", "analyse": "", "verdict": "", "sentence": "", "punchline": "" }',
  });

  const verdict = result
    ? [result.analyse, result.verdict, result.sentence, result.punchline]
        .filter(Boolean).join('\n\n')
    : 'Le tribunal est en délibération… et le juge s\'est endormi. Revenez plus tard.';

  // Transfert des 50 coins uniquement sur un gagnant explicite.
  let winnerId = null;
  let loserId  = null;
  let penaltyMsg = '';

  if (result?.gagnant === 'plaignant') {
    winnerId = c.plaignantId;
    loserId  = c.defendeurId;
  } else if (result?.gagnant === 'defendeur') {
    winnerId = c.defendeurId;
    loserId  = c.plaignantId;
  }

  // Enregistrer l'affrontement pour les rivalités automatiques
  if (guildId) {
    try {
      const Features = require('../../services/ai/Features');
      if (await Features.isEnabled('rivalites')) {
        await require('../../services/RivalryService')
          .recordMatch(guildId, c.plaignantId, c.defendeurId, winnerId, 'tribunal')
          .catch(() => null);
      }
    } catch {}
  }

  if (winnerId && loserId) {
    try {
      await UserRepository.findOrCreate(
        winnerId,
        winnerId === c.plaignantId ? c.plaignantName : c.defendeurName
      ).catch(() => null);
      const spend = await UserRepository.spendCoins(loserId, 50);
      if (spend.success) {
        await UserRepository.addCoins(winnerId, 50);
        penaltyMsg = '\n\n💸 **Amende exécutée** : 50 🪙 ont été transférés du perdant au gagnant.';
      } else {
        penaltyMsg = `\n\n💸 Le perdant n'a pas assez de coins pour l'amende (solde : ${spend.balance ?? 0} 🪙) — il repart libre.`;
      }
    } catch {}
  }

  const description = ('**Litige :** ' + c.litige + '\n\n' + verdict + penaltyMsg).slice(0, 4090);

  try {
    await interaction.editReply({
      embeds: [embedBuilder.base(0x8E44AD)
        .setTitle('⚖️ VERDICT DU TRIBUNAL NEXUS')
        .setDescription(description)
        .addFields(
          { name: '🧑‍💼 Plaignant', value: '<@' + c.plaignantId + '>', inline: true },
          { name: '🧑‍💼 Défendeur', value: '<@' + c.defendeurId + '>', inline: true },
        )
        .setFooter({ text: 'Verdict définitif. L\'appel n\'existe pas ici.' })
        .setTimestamp()],
    });
  } catch (e) {
    logger.warn(`[Tribunal] editReply verdict : ${e.message}`);
    interaction.channel?.send({ embeds: [embedBuilder.base(0x8E44AD)
      .setTitle('⚖️ VERDICT DU TRIBUNAL NEXUS')
      .setDescription(description.slice(0, 4000))], allowedMentions: { parse: [] } }).catch(() => {});
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('tribunal')
    .setDescription('⚖️ L\'IA tranche un désaccord — le défendeur doit accepter, sans appel')
    .addUserOption(o => o.setName('adversaire').setDescription('La personne en face de toi').setRequired(true))
    .addStringOption(o => o.setName('litige').setDescription('Le sujet du désaccord (max 200 chars)').setRequired(true).setMaxLength(200))
    .addStringOption(o => o.setName('ton_argument').setDescription('Ton argument principal').setRequired(true).setMaxLength(300))
    .addStringOption(o => o.setName('argument_adverse').setDescription('L\'argument de ton adversaire').setRequired(true).setMaxLength(300)),

  async execute(interaction) {
    const adversaire   = interaction.options.getUser('adversaire');
    const litige       = interaction.options.getString('litige');
    const argPlaignant = interaction.options.getString('ton_argument');
    const argDefendeur = interaction.options.getString('argument_adverse');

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

    const token = crypto.randomBytes(8).toString('hex');
    _pending.set(token, {
      plaignantId:   interaction.user.id,
      plaignantName: interaction.user.username,
      defendeurId:   adversaire.id,
      defendeurName: adversaire.username,
      litige, argPlaignant, argDefendeur,
      expiresAt: Date.now() + ACCEPT_TTL,
    });
    // Nettoyage paresseux des cas expirés
    for (const [k, v] of _pending) if (v.expiresAt < Date.now()) _pending.delete(k);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`tribunal_ok_${token}`).setLabel('J\'accepte le procès').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`tribunal_no_${token}`).setLabel('Je refuse').setStyle(ButtonStyle.Danger),
    );

    try {
      await interaction.editReply({
        content: `<@${adversaire.id}> — on te poursuit en justice. Accepte ou refuse (2 min).`,
        embeds: [caseEmbed(interaction, adversaire, litige, argPlaignant, argDefendeur)],
        components: [row],
      });
    } catch (e) {
      logger.error(`[Tribunal] editReply : ${e.message}`);
      _pending.delete(token);
      return interaction.followUp({ content: 'Erreur lors de la présentation du procès.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  },

  // Routé depuis interactionCreate pour les boutons tribunal_*
  async handleButton(interaction) {
    const [action, token] = interaction.customId.replace('tribunal_', '').split('_');
    const c = _pending.get(token);
    if (!c) {
      return interaction.reply({ content: 'Ce procès a expiré ou déjà été traité.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    if (c.expiresAt < Date.now()) {
      _pending.delete(token);
      return interaction.reply({ content: 'Délai de 2 minutes dépassé — le procès est caduc.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    // Seul le défendeur peut accepter ou refuser
    if (interaction.user.id !== c.defendeurId) {
      return interaction.reply({ content: 'Ce choix appartient au défendeur.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    if (action === 'no') {
      _pending.delete(token);
      return interaction.update({
        content: `⚖️ **Procès refusé** par <@${c.defendeurId}> — le tribunal n'a pas siégé.`,
        embeds: [], components: [],
      }).catch(() => {});
    }
    // action === 'ok' → le tribunal siège
    await runTrial(interaction, token);
  },
};
