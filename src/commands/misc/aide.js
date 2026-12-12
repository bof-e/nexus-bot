const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const embedBuilder = require('../../utils/embedBuilder');
const pkg = require('../../../package.json');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('aide')
    .setDescription('Affiche toutes les commandes de Nexus'),

  async execute(interaction) {
    const embed = new EmbedBuilder()
      .setColor(embedBuilder.COLORS.gaming)
      .setTitle('🤖 Nexus — Toutes les commandes')
      .setThumbnail(interaction.client.user.displayAvatarURL({ size: 128 }))
      .addFields(
        {
          name: '✨ Progression',
          value: [
            '`/profil [@user]` — Fiche complète : niveau, XP, coins, réputation, badges',
            '`/carte [@user]` — Carte de joueur : niveau, coins, clan, duo vocal, saison',
            '`/niveau` — Ta progression et la roadmap des prochains niveaux',
            '`/top [limite]` — Classement XP du serveur',
            '`/daily` — Bonus XP quotidien + gestion du streak',
            '`/missions` — Missions quotidiennes et hebdomadaires',
            '`/badges [@user]` — Catalogue des badges (certains restent secrets)',
            '`/saison info/top/historique/terminer` — Classement saisonnier (reset XP)',
          ].join('\n'),
        },
        {
          name: '🎮 Jeux & Stats',
          value: [
            '`/stats [@user]` — Détail du temps de jeu par jeu',
            '`/rattrapage` — Résume ce que tu as raté depuis ton dernier message',
            '_Les sessions sont trackées automatiquement via ta présence Discord_',
          ].join('\n'),
        },
        {
          name: '💰 Économie',
          value: [
            '`/economie work` — Travaille pour gagner des coins (cooldown 1h)',
            '`/economie virement @membre <montant>` — Transfère des coins',
            '`/coinflip <pile|face> [mise]` — Parie tes coins',
            '`/rep @membre` — Donne +1 réputation (1 fois / 24h par cible)',
            '`/boutique` — Achète boosts XP, VIP, bonus de réputation',
            '`/inventaire` — Tes achats et boosts actifs',
            '`/bourse marche/acheter/vendre/cours/portefeuille` — Actions sur les emojis custom',
          ].join('\n'),
        },
        {
          name: '⚔️ Social & Fun',
          value: [
            '`/duel @user` — Pierre-feuille-ciseaux (récompenses limitées par paire)',
            '`/quiz [nombre] [difficulte]` — Questions gaming enchaînées',
            '`/tribunal @user <litige> <argument>` — L\'IA tranche un désaccord (le défendeur se défend)',
            '`/rivalite [@user]` — Bilan des rivalités automatiques',
          ].join('\n'),
        },
        {
          name: '📊 Communauté',
          value: [
            '`/sond <question> <opt1> <opt2> [...]` — Sondage (15 XP par vote)',
            '`/giveaway start/reroll` — Giveaways avec tirage automatique',
            '`/suggestion ajouter/liste` — Boîte à idées communautaire',
            '`/lfg creer/liste` — Trouve des coéquipiers (Looking For Group)',
            '`/tournoi creer/match/resultat` — Tournois auto-organisés',
          ].join('\n'),
        },
        {
          name: '🏴 Clans & Mercenaires',
          value: [
            '`/clan creer/rejoindre/quitter/transferer/info/top/dissoudre` — Équipes permanentes',
            '`/mercenaire contrats/rejoindre/poster/mes_contrats` — Gagne des coins en générant de l\'XP pour un clan',
          ].join('\n'),
        },
        {
          name: '🎫 Support & Vocal',
          value: [
            '`/ticket` — Ouvre un ticket de support privé avec l\'équipe',
            '`/vocal qui/moi/duos/confidentialite` — Suivi vocal en métadonnées (qui, avec qui, opt-out)',
            '`_Salons temporaires_ — Rejoins le salon Hub pour créer ton salon vocal perso',
          ].join('\n'),
        },
        {
          name: '🎌 AniList',
          value: [
            '`/register <pseudo>` — Lie ton compte AniList à Discord',
            '`/aniboard` — Classement anime du serveur (temps de visionnage)',
          ].join('\n'),
        },
        {
          name: '🤖 IA & Recherche',
          value: [
            '`/recherche <requête>` — Recherche web + résumé par Nexus',
            '`/rattrapage` — Ce que tu as raté (messages, annonces, XP)',
            '`/memoire activer/desactiver/voir/oublier` — Contrôle ta mémoire long terme',
            '`/ai salon/reset/statut` — Gérer le salon IA dédié *(admin)*',
            '**Mentionne Nexus** ou **réponds à un de ses messages** pour lui parler.',
            '_Clic droit sur un message : Demander à Nexus, Résumer, Fact-check, Traduire_',
          ].join('\n'),
        },
        {
          name: '🛠️ Modération',
          value: [
            '`/warn add/list/clear` — Avertissements progressifs (auto-mute)',
            '`/mod ban/kick/timeout/unban/history` — Sanctions avancées',
            '`/reactionrole` — Rôles attribués par réaction',
          ].join('\n'),
        },
        {
          name: '⚙️ Administration',
          value: [
            '`/config` — Salons, rôles, automod, welcome, fonctions IA',
            '`/event start/stop` — Lancer/arrêter un événement XP ×2',
            '`/evenements` — Événements aléatoires (pluie de coins, quiz flash, boss raid…)',
            '`/autopost status/recap/rss/notif/rappel` — Messages automatiques',
            '`/kb` — Base de connaissances (RAG) pour l\'IA',
            '`/notif on/off` — Notifications de présence',
            '`/rappel on/off/set` — Rappels automatiques',
            '`/verify` — Système de vérification',
          ].join('\n'),
        },
        {
          name: '📈 Système XP',
          value: [
            '• **+5 XP/min** en jouant à un jeu (plafonné à 60/heure)',
            '• **+5 XP** par message éligible (cooldown de 2 min)',
            '• **+15 XP** par vote dans un sondage',
            '• **+25 XP** pour le bonus daily (× streak)',
            '• **+30 XP** pour gagner un duel',
          ].join('\n'),
        },
        {
          name: '🔧 Utilitaires',
          value: [
            '`/ping` — Latence du bot',
            '`/aide` — Cette page',
          ].join('\n'),
        },
      )
      .setFooter({ text: `Nexus v${pkg.version} · Un bot vivant pour votre communauté gaming` })
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};
