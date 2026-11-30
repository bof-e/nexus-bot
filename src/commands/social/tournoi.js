const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const Tournament   = require('../../database/models/Tournament');
const Features     = require('../../services/ai/Features');
const embedBuilder = require('../../utils/embedBuilder');
const logger       = require('../../utils/logger');

// Inscription par boutons : tour_join_<id> / tour_leave_<id> / tour_start_<id>
const OPEN_MS = 24 * 3600_000; // inscriptions ouvertes 24 h max

function bracketEmbed(t) {
  const players = t.players.map((id, i) => `${i + 1}. <@${id}>`).join('\n') || 'Personne pour l\'instant';
  return embedBuilder.base(0xE74C3C)
    .setTitle(`🏆 TOURNOI — ${t.game}`)
    .setDescription(
      `**Format :** ${t.format === 'double' ? 'Double élimination' : 'Élimination simple'} · **Équipes de :** ${t.teamSize}\n` +
      `**Début :** <t:${Math.floor(t.startsAt.getTime() / 1000)}:R>\n**Max :** ${t.maxPlayers} joueurs\n\n` +
      `**Participants (${t.players.length}/${t.maxPlayers}) :**\n${players}`
    )
    .setFooter({ text: `Organisateur : ${t.organizerId}` })
    .setTimestamp();
}

function bracketOf(players) {
  // Élimination simple : mélange + paires adjacentes
  const shuffled = [...players].sort(() => Math.random() - 0.5);
  const rounds = [];
  let round = shuffled;
  let r = 1;
  while (round.length > 1) {
    const matches = [];
    for (let i = 0; i < round.length; i += 2) {
      matches.push({ a: round[i], b: round[i + 1] || null, winner: null });
    }
    rounds.push({ round: r, matches });
    round = matches.filter(m => m.b).map(m => m.a); // approximation : les gagnants avancent
    r++;
  }
  return { rounds, champion: round[0] || null };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('tournoi')
    .setDescription('🏆 Tournois auto-organisés')
    .addSubcommand(s => s.setName('creer')
      .setDescription('Créer un tournoi (inscriptions par bouton)')
      .addStringOption(o => o.setName('jeu').setDescription('Le jeu').setRequired(true))
      .addStringOption(o => o.setName('format').setDescription('Format').setRequired(false)
        .addChoices({ name: 'Élimination simple', value: 'simple' }, { name: 'Double élimination', value: 'double' }))
      .addIntegerOption(o => o.setName('taille_equipe').setDescription('Joueurs par équipe (1-5)').setRequired(false))
      .addIntegerOption(o => o.setName('max_joueurs').setDescription('Nb max de participants').setRequired(false))
      .addStringOption(o => o.setName('debut').setDescription('Date/heure de début (ex: "samedi 20h")').setRequired(false)))
    .addSubcommand(s => s.setName('resultat')
      .setDescription('Déclarer le vainqueur d\'un tournoi en cours')
      .addStringOption(o => o.setName('gagnant').setDescription('ID ou @ du gagnant').setRequired(true)))
    .setDMPermission(false),

  async execute(interaction) {
    if (!(await Features.isEnabled('tournois'))) {
      return interaction.reply({ content: 'Les tournois ne sont pas activés (`/config ia tournois true`).', flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();

    if (sub === 'creer') {
      const game = interaction.options.getString('jeu').slice(0, 60);
      const format = interaction.options.getString('format') || 'simple';
      const teamSize = Math.min(Math.max(interaction.options.getInteger('taille_equipe') || 1, 1), 5);
      const maxPlayers = Math.min(Math.max(interaction.options.getInteger('max_joueurs') || 16, 2), 64);
      // Date : parse simple ou +24h par défaut
      const debutStr = interaction.options.getString('debut');
      let startsAt = new Date(Date.now() + OPEN_MS);
      if (debutStr) {
        const parsed = new Date(debutStr);
        if (!isNaN(parsed)) startsAt = parsed;
      }
      try { await interaction.deferReply(); } catch { return; }
      const t = await Tournament.create({
        guildId: interaction.guild.id, channelId: interaction.channelId,
        organizerId: interaction.user.id, game, format, teamSize, maxPlayers, startsAt,
      });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`tour_join_${t._id}`).setLabel('S\'inscrire').setStyle(ButtonStyle.Success).setEmoji('✅'),
        new ButtonBuilder().setCustomId(`tour_leave_${t._id}`).setLabel('Se désinscrire').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`tour_start_${t._id}`).setLabel('Lancer le tournoi').setStyle(ButtonStyle.Primary).setEmoji('🚀'),
      );
      const msg = await interaction.channel.send({ embeds: [bracketEmbed(t)], components: [row], allowedMentions: { parse: [] } }).catch(() => null);
      if (msg) { t.messageId = msg.id; await t.save().catch(() => {}); }
      return interaction.editReply({ content: `✅ Tournoi créé : <#${interaction.channelId}>` });
    }

    if (sub === 'resultat') {
      const raw = interaction.options.getString('gagnant');
      const winnerId = raw.replace(/\D/g, '');
      const t = await Tournament.findOne({ guildId: interaction.guild.id, status: 'en_cours' }).sort({ createdAt: -1 });
      if (!t) return interaction.reply({ content: 'Aucun tournoi en cours.', flags: MessageFlags.Ephemeral });
      if (interaction.user.id !== t.organizerId && !interaction.member.permissions.has(PermissionFlagsBits.ManageEvents)) {
        return interaction.reply({ content: 'Seul l\'organisateur peut déclarer le résultat.', flags: MessageFlags.Ephemeral });
      }
      t.status = 'termine'; t.winnerId = winnerId; await t.save();
      return interaction.reply({
        embeds: [embedBuilder.base(0xF1C40F).setTitle('🏆 TOURNOI TERMINÉ').setDescription(`Vainqueur : <@${winnerId}>\n**${t.game}** — GG !`)],
      });
    }
  },

  async handleButton(interaction) {
    const [action, id] = interaction.customId.replace('tour_', '').split('_');
    const t = await Tournament.findById(id).catch(() => null);
    if (!t || t.status !== 'inscriptions') {
      return interaction.reply({ content: 'Tournoi introuvable ou déjà lancé.', flags: MessageFlags.Ephemeral });
    }
    const uid = interaction.user.id;

    if (action === 'join') {
      if (t.players.includes(uid)) return interaction.reply({ content: 'Tu es déjà inscrit.', flags: MessageFlags.Ephemeral });
      if (t.players.length >= t.maxPlayers) return interaction.reply({ content: 'Tournoi complet.', flags: MessageFlags.Ephemeral });
      t.players.push(uid); await t.save();
      return interaction.update({ embeds: [bracketEmbed(t)], components: interaction.message.components });
    }
    if (action === 'leave') {
      t.players = t.players.filter(p => p !== uid); await t.save();
      return interaction.update({ embeds: [bracketEmbed(t)], components: interaction.message.components });
    }
    if (action === 'start') {
      if (interaction.user.id !== t.organizerId && !interaction.member.permissions.has(PermissionFlagsBits.ManageEvents)) {
        return interaction.reply({ content: 'Seul l\'organisateur peut lancer.', flags: MessageFlags.Ephemeral });
      }
      if (t.players.length < 2) return interaction.reply({ content: 'Il faut au moins 2 participants.', flags: MessageFlags.Ephemeral });
      t.status = 'en_cours';
      t.bracket = bracketOf(t.players);
      await t.save();
      return interaction.update({
        embeds: [bracketEmbed(t).setTitle(`🏁 TOURNOI EN COURS — ${t.game}`)],
        components: [],
      });
    }
  },
};
