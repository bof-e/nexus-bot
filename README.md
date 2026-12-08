<div align="center">

# ⚡ Nexus Bot

**Le bot Discord gaming communautaire tout-en-un.**

[![Discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.js.org)
[![Node.js](https://img.shields.io/badge/node.js-20%2B-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![MongoDB](https://img.shields.io/badge/mongodb-atlas-47A248?style=flat-square&logo=mongodb&logoColor=white)](https://mongodb.com)
[![DeepSeek](https://img.shields.io/badge/deepseek-flash-4D6BFE?style=flat-square)](https://platform.deepseek.com)
[![Version](https://img.shields.io/badge/version-2.2.0-brightgreen?style=flat-square)]()
[![Commandes](https://img.shields.io/badge/commandes-31-blue?style=flat-square)]()

[**Démo**](#) · [**Documentation**](./COMMANDES.md) · [**Installation**](#installation)

</div>

---

## 🎯 Qu'est-ce que Nexus ?

Nexus est un bot Discord **clé en main** conçu pour les serveurs gaming. Il transforme une communauté passive en un écosystème vivant : chaque message, chaque partie, chaque interaction crée de la valeur pour les membres.

**31 commandes slash. 17 modèles de données. Une IA intégrée. Zéro configuration complexe.**

---

## ✨ Fonctionnalités

### 🏆 Progression & Gamification
Système XP complet avec niveaux, rôles automatiques et badges collectionnables.

| Commande | Description |
|---|---|
| `/profil [@membre]` | Profil enrichi : XP, niveau (barre visuelle), coins, réputation, rang de saison, clan, AniList, badges, top 3 jeux |
| `/top [limite]` | Classement XP du serveur |
| `/niveau` | Roadmap des prochains niveaux avec XP requis et milestones |
| `/daily` | Bonus quotidien XP + coins avec streak cumulatif (récompense doublée après 7 jours) |
| `/missions` | 4 missions quotidiennes + 4 hebdomadaires avec barres de progression |
| `/badges [@membre]` | Catalogue des badges + badges secrets (shadow) |
| `/saison info/top/historique/terminer` | Classement saisonnier — reset XP, podium archivé |

> **Milestones automatiques** : niveau 5 → Rookie, niveau 15 → Vétéran, niveau 30 → Légende

---

### 🪙 Économie virtuelle
Système de coins cohérent : chaque action en rapporte, chaque article a un impact réel.

| Commande | Description |
|---|---|
| `/boutique voir/acheter` | Boost XP ×2/×3, rôle VIP, +réputation, reset daily |
| `/inventaire` | Achats passés + boost XP actif avec temps restant |
| `/bourse marche/acheter/vendre/cours/portefeuille` | **Bourse spéculative** sur les emojis du serveur — prix fluctuant selon l'utilisation |
| `/rep @membre` | +1 réputation communautaire (1 fois / 24h par cible) |
| `/coinflip [mise]` | Pile ou face avec pari optionnel en coins |

---

### 🎮 Mini-jeux & Social
| Commande | Description |
|---|---|
| `/duel @adversaire` | Pierre-feuille-ciseaux — XP au gagnant, win streak (5 victoires = badge 🔥) |
| `/quiz` | Question gaming aléatoire (30s) |
| `/coinflip [mise]` | Pile ou face avec animation et pari |
| `/sond <question> <options>` | Sondage jusqu'à 8 options, clôture automatique |
| `/tribunal @adversaire` | L'IA tranche un désaccord — verdict + transfert 50 coins |
| `/suggestion ajouter/liste/traiter` | Boîte à idées communautaire avec votes 👍👎 |

---

### 🏴 Clans & Mercenariat
| Commande | Description |
|---|---|
| `/clan creer/rejoindre/quitter/info/top/dissoudre` | Équipes permanentes — XP contribue au total clan |
| `/mercenaire contrats/rejoindre/poster/mes_contrats` | Contrats payants entre clans — XP contre coins |

---

### 🔍 LFG — Looking For Group
| Commande | Description |
|---|---|
| `/lfg creer/liste` | Annonces avec bouton Rejoindre, expiration automatique |

---

### 🤖 IA (DeepSeek + agent outillé)
Personnalité de rival gaming — sarcastique, compétitif, toujours en personnage.

- **Mention** `@Nexus` n'importe où — réponse rapide via DeepSeek (`deepseek-flash`)
- **Répondre à un de ses messages** ou **salon IA dédié** (`/ai salon`)
- **16 outils** : profil, classements, missions, vocal, aide commandes, recherche web, résumé de salon
- **Actions confirmées** : LFG, sondages, rappels, événements, giveaways, warns — toujours via boutons Confirmer/Annuler
- **Mémoire** : faits durables par membre (embeddings Gemini) — `/memoire activer|voir|oublier`
- **Base de connaissance** : règles/FAQ interrogeables — `/kb` (admin)
- **Menus contextuels** : clic droit sur un message → Demander à Nexus, Résumer, Fact-check, Traduire
- **Vision** : images jointes analysées (max 4, 5 Mo) — `/config ia vision`
- **Modération assistée** : détection liens suspects/phishing avec boutons modo — `/config ia mod_lien`. **Désactivé (défaut)** = comportement historique : tout lien hors liste blanche est supprimé. **Activé** = l'IA juge le lien (suppression auto si phishing/arnaque à haute confiance, signalement aux mods sinon).
- **Secours en cascade** : DeepSeek → Gemini → OpenRouter (modèles `:free`) — chaque provider s'ajoute seulement si sa clé est configurée
- `/recherche <requête>` — recherche web + résumé sourcé
- **Gouverneur d'initiatives** : 13 détecteurs (silence, pic d'activité, convergence de joueurs, LFG orphelin, retard de clan, guerre de territoires, patch notes, belle de duel, arcs narratifs…) et 10 actions (message, encouragement, révélation de badge secret, contrat mercenaire, LFG, quiz, duel, événement, XP rush). Modes `off` / `shadow` / `live` via `/config ia initiatives` — voir la section dédiée ci-dessous.

---

### ✦ Gouverneur d'initiatives

Nexus ne parle plus seulement quand on l'interpelle : un **gouverneur déterministe** observe le pouls du serveur (toutes les 2 min + à chaque événement du bus) et décide *quand* prendre la parole — et *quand se taire*.

- **Score = poids appris × pertinence × nouveauté × timing × (1 − fatigue)**, seuil θ, plafonds (6/jour, 40 min d'écart, heures calmes 23h–8h Cotonou, salons whitelistés, max 3 membres nommés)
- **Réservation atomique** par clé de déduplication + **revalidation** avant chaque envoi
- **Mode shadow** : tout est journalisé (« j'aurais dit… ») sans rien poster — recommandé ~7 jours avant le passage en `live`
- **Apprentissage** : chaque initiative est mesurée 30 min après envoi (réactions, réponses) et les poids par type s'adaptent (EWMA, bornés 0,3–1,5, suspension si < 0,4)
- **Opt-out** : bouton « Ne plus me cibler » sous les messages qui nomment quelqu'un
- **Console web** `/dashboard` : journal complet, poids adaptatifs, et configuration en un clic (fonctions, mode, détecteurs, salons)

---

### 🎌 AniList
| Commande | Description |
|---|---|
| `/register <pseudo>` | Lier son compte AniList à Discord |
| `/aniboard` | Classement anime du serveur par temps de visionnage |

---

### 🛡️ Modération progressive
| Commande | Description |
|---|---|
| `/warn add/list/clear` | Avertissements — mute auto 1h (3 warns) et 24h (5 warns) |

---

### ⚙️ Administration
| Commande | Description |
|---|---|
| `/autopost status/recap/rss/notif/rappel` | Activer/désactiver les messages automatiques |
| `/ai salon/reset/statut` | Configurer l'IA |
| `/event start/stop` | Événement XP ×2 |
| `/rappel on/off/set` | Rappels planifiés |

---

### 🔊 Vocal
- **Salons temporaires** : rejoindre le salon Hub crée un salon privé, supprimé quand vide
- **Capture de territoire** : le clan majoritaire contrôle le salon (+2 XP/min), renommage automatique
- **Suivi métadonnées** : `/vocal qui|moi|duos|confidentialite` — qui est en vocal, temps cumulé par duo, opt-out avec purge de l'historique (jamais d'audio)

---

### 📬 Messages automatiques
| Déclencheur | Contenu |
|---|---|
| Toutes les 6h | Récap XP + classement |
| Toutes les heures | Mises à jour patch notes (Warframe, Genshin, Wuthering Waves) |
| Toutes les 10min | Fermeture des LFG expirés |
| Chaque lundi 3h30 | Nettoyage DB missions |
| Minuit | Reset bourse aux emojis |
| Dimanche 21h | Récap hebdomadaire narré (`/config ia recap_hebdo`) |
| Toutes les 2 min + événements | Gouverneur d'initiatives (détection → décision → envoi planifié) |
| 19h40 | Arc narratif du jour (un boss qui revient plus fort, nommé d'après le lore) |
| 30 min après chaque initiative | Mesure des outcomes (réactions/réponses) → adaptation des poids |
| En direct | Notifications gaming, level-up, badges |

---

## 🎭 Badges (13 visibles + 5 secrets)

| Badge | Condition |
|---|---|
| 🥉 Débutant | Niveau 5 |
| 🥈 Confirmé | Niveau 15 |
| 🥇 Expert | Niveau 30 |
| ⚔️ Combattant | Premier duel gagné |
| 🔥 Imbattable | 5 victoires consécutives en duel |
| 🎓 Érudit | Quiz complété |
| 🗳️ Votant | Participer à un sondage |
| 🎮 Gamer | Première session de jeu |
| + 5 badges secrets | Conditions cachées à découvrir |

---

## 🚀 Installation

### Prérequis
- Node.js 20+ (22 LTS recommandé)
- MongoDB Atlas (gratuit)
- Bot Discord — intents requis : `Guilds`, `GuildPresences`, `GuildMembers`, `GuildMessages`, `MessageContent`, `GuildMessageReactions`, `GuildVoiceStates`
- Clé [DeepSeek](https://platform.deepseek.com) (payant à l'usage, peu cher)
- Clé [Google AI Studio](https://aistudio.google.com) (optionnel — secours IA + embeddings)

### 1. Cloner & installer
```bash
git clone https://github.com/bof-e/nexus-bot.git
cd nexus-bot
npm install
```

### 2. Configurer
```bash
cp .env.example .env
# Remplir les variables obligatoires
```

```env
TOKEN=              # Token bot Discord
CLIENT_ID=          # ID application Discord
MONGODB_URI=        # URI MongoDB Atlas
DEEPSEEK_API_KEY=   # Clé DeepSeek (obligatoire pour le chat IA)
GEMINI_API_KEY=     # Clé Gemini (embeddings mémoire + secours optionnel)
OPENROUTER_API_KEY= # Optionnel : secours gratuit (modèles :free)
GEMINI_API_KEY=     # Optionnel : secours IA + embeddings (gratuit)

# Optionnel
GOOGLE_CSE_KEY=     # Meilleure recherche web
SERP_API_KEY=       # Alternative recherche
AI_CHANNEL_ID=      # Salon IA dédié
VOICE_HUB_CHANNEL_ID= # Salon vocal Hub
ADMIN_API_KEY=      # Clé de la console /dashboard (stats + config IA)
```

### 3. Déployer et lancer
```bash
npm run deploy   # Enregistre les commandes slash
npm start        # Lancer le bot
```

### Déploiement sur Render
1. Connecter le repo GitHub
2. **Build** : `npm install`
3. **Start** : `node src/index.js`
4. Ajouter les variables d'env dans le dashboard
5. **Health Check Path** : `/health`
6. Une fois : `node deploy-commands.js` en local avec le `.env` pour enregistrer les slash commands (instantané si `GUILD_ID` est défini)

### 🖥️ Console d'administration

`https://<ton-service>.onrender.com/dashboard` — stats communauté (actifs, vocal, coût IA), journal des initiatives avec poids adaptatifs, et configuration en un clic (fonctions IA, mode du gouverneur off/shadow/live, détecteurs, salons autorisés). Accès protégé par `ADMIN_API_KEY`.

---

## 📁 Architecture

```
nexus-bot/
├── src/
│   ├── commands/
│   │   ├── admin/        (ai, autopost, config, evenements, event, kb, mod, notif, rappel, reactionrole, verify, warn)
│   │   ├── ai/           (memoire, vocal)
│   │   ├── anime/        (aniboard, register)
│   │   ├── context/      (ask-nexus, fact-check, resume, traduire)
│   │   ├── economy/      (bourse, economie)
│   │   ├── gamification/ (badges, boutique, daily, inventaire, missions, niveau, profil, saison, top)
│   │   ├── misc/         (aide, ping, rattrapage, recherche, stats)
│   │   ├── polls/        (sond)
│   │   └── social/       (carte, clan, coinflip, duel, giveaway, lfg, mercenaire, quiz, rep, rivalite, suggestion, tickets, tournoi, tribunal)
│   ├── database/
│   │   ├── models/       (38 modèles Mongoose)
│   │   └── *Repository   (17 repositories)
│   ├── events/           (clientReady, guildMemberAdd, interactionCreate, messageCreate, presenceUpdate, voiceStateUpdate)
│   ├── services/
│   │   ├── ai/           (agent, outils, mémoire, LLM)
│   │   ├── initiative/   (Gouverneur + 13 détecteurs + 10 actions + voix)
│   │   └── *Service      (Announcer, ClanCampaignService, CronService, DuelService, HallOfFameService, LoreService, LFGService, NexusBus, OnboardingService, PulseService, RandomEventService, RivalryService, RSSService, ShadowBadgeService, StoryArcService, VoiceTrackerService, WebSearchService, XPService)
│   ├── server.js         (Express : /health, /dashboard, /api/*)
│   └── server/dashboard.html (console admin)
│   └── utils/            (embedBuilder, levelCalc, logger, randomResponses)
├── config/index.js
├── .env.example
└── package.json
```

---

## 🛒 Licence & Usage Commercial

Nexus est sous **Business Source License 1.1 (BUSL-1.1)** — voir `LICENSE`.

- **Cœur gratuit** : tu peux utiliser, modifier et auto-héberger Nexus pour **ta propre communauté** (y compris en production).
- **Non autorisé sans licence commerciale** : revendre Nexus, le proposer en service hébergé/manuel/SaaS à des tiers, ou le white-labeler.
- **Conversion** : le 31 décembre 2030, la licence bascule automatiquement vers **Apache-2.0** (voir `LICENSE`, paramètre *Change License*).
- **Modules premium** : certains modules propriétaires (éventuels modules SaaS/enterprise) ne sont **pas** couverts par la BUSL — voir `NOTICE-PREMIUM.md`.
- **Dépendances** : voir `THIRD-PARTY-NOTICES.md` pour la liste des composants tiers et leurs licences.

Pour toute demande de licence commerciale, contacte le développeur directement.

---

*Nexus v3.0 — Discord.js v14 · MongoDB Atlas · DeepSeek · Node.js 20+*
