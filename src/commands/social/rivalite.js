const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const RivalryService = require('../../services/RivalryService');
const Features      = require('../../services/ai/Features');
const embedBuilder  = require('../../utils/embedBuilder');

function bilan(guild, r, userId, otherId) {
  const iAmA = r.userA === userId;
  const me = iAmA ? { w: r.winsA, l: r.winsB } : { w: r.winsB, l: r.winsA };
  const other = guild.members.cache.get(otherId)?.user || { username: 'inconnu' };
  const series = r.series ? (r.series === (iAmA ? 'A' : 'B') ? 'toi' : other.username) : null;
  return `**${r.encounters}** affrontements — **${me.w}V / ${me.l}D** pour toi.\n` +
    (series ? `Série en cours : **${series}** (${r.seriesCount})\n` : '') +
    (r.optOut.includes(userId) || r.optOut.includes(otherId) ? '⚠️ Rivalité en mode silencieux (opt-out).' : '');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rivalite')
    .setDescription('⚔️ Bilan des rivalités automatiques')
    .addUserOption(o => o.setName('membre').setDescription('Le rival à afficher').setRequired(false))
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await Features.isEnabled('rivalites'))) {
      return interaction.reply({ content: 'Les rivalités ne sont pas activées (`/config ia rivalites true`).', flags: MessageFlags.Ephemeral });
    }
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }

    const target = interaction.options.getUser('membre');
    if (target) {
      if (target.id === interaction.user.id) {
        return interaction.editReply({ content: 'Tu ne peux pas être ton propre rival. Quelqu\'un de plus compétent, peut-être.' });
      }
      const r = await RivalryService.getRivalry(interaction.guild.id, interaction.user.id, target.id);
      if (!r || !r.encounters) {
        return interaction.editReply({ content: `Aucune rivalité enregistrée avec <@${target.id}>. Encore.` });
      }
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`riv_off_${target.id}`).setLabel('Refuser cette rivalité').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`riv_on_${target.id}`).setLabel('Réactiver').setStyle(ButtonStyle.Success),
      );
      return interaction.editReply({
        embeds: [embedBuilder.base(0xE74C3C).setTitle(`⚔️ Rivalité : toi vs ${target.username}`).setDescription(bilan(interaction.guild, r, interaction.user.id, target.id))],
        components: [row],
      });
    }

    const list = await RivalryService.listFor(interaction.guild.id, interaction.user.id);
    if (!list.length) {
      return interaction.editReply({ content: 'Aucune rivalité pour l\'instant — affronte quelqu\'un au tribunal et reviens.' });
    }
    const lines = list.map(r => {
      const other = r.userA === interaction.user.id ? r.userB : r.userA;
      return `• <@${other}> — ${bilan(interaction.guild, r, interaction.user.id, other)}`;
    });
    return interaction.editReply({
      embeds: [embedBuilder.base(0xE74C3C).setTitle('⚔️ Tes rivalités').setDescription(lines.join('\n\n').slice(0, 3900))],
    });
  },

  async handleButton(interaction) {
    const [action, otherId] = interaction.customId.replace('riv_', '').split('_');
    const value = action === 'off';
    await RivalryService.optOut(interaction.guild.id, interaction.user.id, otherId, value);
    await interaction.update({
      content: value ? 'Rivalité désactivée — Nexus ne proposera plus de trash-talk avec ce membre.' : 'Rivalité réactivée.',
      embeds: [], components: [],
    }).catch(() => {});
  },
};
