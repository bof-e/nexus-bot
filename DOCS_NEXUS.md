# ⚡ Nexus Bot — Guide Complet & Lore

Bienvenue dans l'univers de **Nexus**, le bot ultime conçu pour transformer ton serveur Discord en un véritable écosystème gaming vivant et interactif.

---

## 🎭 La Personnalité de Nexus
Nexus n'est pas un assistant poli et ennuyeux. C'est un **rival de jeu vidéo compétitif** :
- **Style** : Sarcastique, piquant, mais toujours fair-play.
- **Langage** : Utilise naturellement le jargon gaming (*skill issue, ez, GG, noob*).
- **Intelligence** : Propulsé par DeepSeek (`deepseek-flash`, avec un secours Gemini optionnel), il peut débattre de builds, chercher des news web ou juger tes litiges au tribunal.

---

## 🛡️ Systèmes de Modération & Sécurité

Nexus protège la communauté avec une main de fer (et une touche de sarcasme).

### 1. Modération Avancée (`/mod`)
- **Ban / Kick** : Expulse les fauteurs de troubles proprement.
- **Timeout** : Met en sourdine les plus bavards.
- **Clear** : Nettoie les salons en un clin d'œil.

### 2. Auto-Modération
Nexus surveille les salons en temps réel :
- **Anti-Spam** : Détecte et supprime les rafales de messages.
- **Filtre de Liens** : Bloque les liens suspects et les publicités non autorisées.
- **Audit Logs** : Toutes les actions sont consignées dans un salon dédié (configurable).

---

## 🎫 Support & Tickets

Un système de support professionnel intégré pour gérer les demandes des membres.
- **Setup** : `/ticket setup` pour créer un portail d'accueil.
- **Workflow** : Création de salons privés, prise en charge par bouton (`Claim`) et fermeture sécurisée.
- **Organisation** : Possibilité de regrouper les tickets dans une catégorie spécifique.

---

## 💰 Économie & Gamification

### 1. Travail & Fortune (`/economie`)
- **Work** : Effectue des missions gaming (stream, tournoi, bug hunt) pour gagner des **Coins**.
- **Transfert** : Envoie des coins à tes amis (ou paie tes dettes).
- **Bourse aux Emojis** : Spécule sur la valeur des emojis du serveur. Plus ils sont utilisés, plus leur prix chute !

### 2. Progression (XP & Niveaux)
- **Activité** : Gagne de l'XP en parlant ou en jouant à tes jeux préférés.
- **Rôles Automatiques** : Débloque les grades *Rookie*, *Vétéran* et *Légende*.
- **Missions** : Des défis quotidiens et hebdomadaires pour booster tes gains.

---

## 🎮 Engagement & Social

- **Duels** : Défie n'importe qui au Pierre-Feuille-Ciseaux via boutons.
- **Quiz Flash** : Des questions de culture gaming surgissent aléatoirement.
- **LFG (Looking For Group)** : Trouve des coéquipiers pour ta prochaine ranked en un clic.
- **Tribunal** : Laisse l'IA trancher tes désaccords avec un verdict sans appel.

---

## ⚙️ Configuration Admin

### 1. Salon de Logs
Pour activer les logs de modération et d'auto-mod :
`/config logs #salon` définit le salon de logs ; `/ai statut` affiche l'état du système IA.

### 2. Reaction Roles
`/reactionrole` : Crée des menus interactifs pour que les membres choisissent leurs jeux ou leurs plateformes.

### 3. IA & Salon dédié
`/ai salon` : Définit un endroit où Nexus répond à absolument tout le monde sans mention.

### 4. Mémoire, Vocal & Fonctions ambiantes
- `/memoire activer|voir|oublier|tout-oublier` : mémoire durable par membre (embeddings Gemini, consentement requis).
- `/vocal qui|moi|duos|confidentialite` : suivi vocal en métadonnées, opt-out avec purge.
- `/kb ajouter|lister|supprimer` : base de connaissance (règles, FAQ, patch notes) interrogeable par Nexus.
- `/config ia <fonction> <actif>` : active les fonctions ambiantes — vision, modération de liens assistée (boutons Supprimer/Avertir/Ignorer), quiz IA, récap hebdo, matchmaking LFG.
- Menus contextuels : clic droit sur un message → Demander à Nexus, Résumer, Fact-check, Traduire.

---

*Nexus v3.0 — "Ez game, ez life."*


## Système nerveux (Phase 1 du plan d'évolution)

- **NexusBus** (`src/services/NexusBus.js`) : bus d'événements observationnel. Les services publient des faits (`xp.gained`, `level.up`, `badge.awarded`, `mission.completed`, `duel.finished`, `quiz.answered`, `voice.joined/left`, `game.started/stopped`, `event.finished`, `lfg.*`, `territory.captured`). Aucun effet de bord ne remonte vers le producteur.
- **Announcer** : voix unique des reconnaissances — fusionne niveau/badge/mission d'un membre sur 60 s, 1 message / 10 min, dans le salon gaming (respecte `notifications_enabled`). Les badges secrets ont une formulation dédiée.
- **PulseService** : capteur de rythme — compteurs 5 min en mémoire, vocal via VoiceTracker, jeux via présences, baseline EWMA par (jour × heure de Cotonou) consolidée horairement dans `PulseBaseline`. `situation()` expose l'ambiance (mort/calme/normal/chaud) — visible dans `/ai statut` (section « Pouls »).
- **ClanDailyXP** : XP de clan par jour, flush groupé 1/min (TTL 45 j) — base de la course des clans.
- **Territoires** : le crédit XP de clan se fait par cron 1/min (avant : seulement lors d'événements vocaux) ; la capture est annoncée dans le salon gaming au lieu de renommer le salon du propriétaire.
- **Toujours aucun comportement autonome par défaut** : le gouverneur est `off` tant que `/config ia initiatives true` + `mode:shadow|live` ne sont pas posés.

## Gouverneur d'initiatives (Phases 2 à 5)

- **`InitiativeGovernor`** (`src/services/initiative/`) : tick toutes les 2 min + sur faits du bus (anti-rebond 20 s). Pour chaque occasion : score = poids appris × pertinence × nouveauté × timing × (1−fatigue) face au seuil θ, puis réservation atomique (`InitiativeLog.dedupeKey` unique), planification 1–12 min, **revalidation** avant envoi. Modes `off` / `shadow` (« j'aurais dit… » dans les logs) / `live`. Plafonds : 6/jour, 2/h, écart 40 min, 90 min/salon, heures calmes 23h–8h Cotonou, ≤3 membres nommés, opt-out par membre (`initiativeOptOut` + bouton « Ne plus me cibler »).
- **13 détecteurs** : milestone, comeback, silence, hot, riseOfActivity, gamersConverge, lfgOrphan, clanLag, territoryWar, patchDrop, seasonHomestretch, duelRematch, storyArc.
- **10 actions** : say, cheer, revealShadow, callout, launchEvent, lfgNudge, rallyClan (contrat mercenaire sponsor Nexus ≤300 coins), patchQuiz, proposeDuel (boutons dans le salon), storyBeat.
- **Voix** (`initiative/voice.js`) : 5 registres (hype, pique, fête, pince, nostalgique), ~30 gabarits par type d'occasion, `validateText` (mentions whitelistées, pas d'URL/rôle/@here), ~70 % gabarits / IA DeepSeek seulement si score > 0,75 et budget ≤ 25 % (`purpose:'initiative'`).
- **Mesure & adaptation** : 30 min après envoi, réactions/réponses lues → `outcome` → `InitiativeStat` poids EWMA bornés [0,3–1,5], suspension < 0,4 pendant 14 j avec réexploration.
- **`DuelService`** : logique de duel extraite de `/duel` — Nexus peut proposer une belle entre deux joueurs via boutons (choix en éphémère, fini le tirage au sort silencieux des MP fermés).
- **`StoryArcService`** : arc narratif de 5 chapitres (~1/jour, 5 j de battement) — un boss nommé d'après le lore (`MemoryItem kind:'lore'`) qui « revient plus fort » chaque jour.
- **Campagnes de clans** : objectifs bornés choisis par IA dans un catalogue fixe, bulletin du soir + lundi, bonus dimanche.
- **LoreService** : faits publics structurés → `MemoryItem kind:'lore'` (TTL 90 j), ~1 initiative sur 3 en cite un.
- **Console `/dashboard`** : stats communauté + journal des initiatives + configuration en un clic (fonctions, mode, détecteurs, salons) — `ADMIN_API_KEY`.
