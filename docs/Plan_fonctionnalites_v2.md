# Nexus Bot — Revue du 30 novembre et plan de fonctionnalités

> **Date :** 30 novembre 2026
> **Branche auditée :** `main` · commit `f58ef1e`
> **Stack :** Node.js ≥ 20 · discord.js v14 · mongoose 8 · @google/genai · express
> **Hôte :** Render (`NODE_ENV=production`)

---

## 1. Revue du 30 novembre

### 1.1 État des corrections (blocs A, B, C)

Les blocs A, B et C sont corrigés (commits `1e42180` à `38da5cf`) : vérifié point par point, tous les modules se chargent, les 47 commandes se construisent.

### 1.2 Restes à corriger

| Priorité | Correctif | Détail |
|---|---|---|
| Moyenne | **Tribunal : validation du défendeur** | Le défendeur ne valide toujours pas le procès. Un membre peut encore écrire les deux arguments et prendre 50 coins à n'importe qui toutes les 5 min. Ajouter un bouton « J'accepte le procès » pour le défendeur (2 min), ou ne transférer les coins que si le défendeur a lui-même rédigé sa défense via un modal. |
| Faible | **summarizeChannel : permission demandeur** | Vérifier aussi `ReadMessageHistory` pour le demandeur, pas seulement pour le bot. |
| Documentation | **`mod_lien` désactivé** | Choix assumé à documenter dans le README : quand `mod_lien` est désactivé, l'ancien comportement s'applique (tout lien hors liste blanche est supprimé). |

---

## 2. Fonctionnalités proposées (valeur / effort / coût IA)

| # | Fonction | Valeur | Effort | Coût IA | S'appuie sur |
|---|---|---|---|---|---|
| 1 | Accueil IA des nouveaux membres | Élevée | 2–3 j | Faible | `guildMemberAdd`, mémoire, LFG |
| 2 | `/rattrapage` : ce que tu as raté | Élevée | 2 j | Moyen (plafonné) | `summarizeChannel` |
| 3 | Planificateur de sessions | Élevée | 3–4 j | Faible | mémoire horaire, stats vocales, événements |
| 4 | Tableau de bord santé de la communauté | Élevée (admins) | 1 sem | Faible | express, AIUsage, vocal, XP |
| 5 | Tournois auto-organisés | Élevée | 1–2 sem | Faible | vision, événements, coins |
| 6 | Tickets assistés par la base de connaissance | Moyenne | 3 j | Faible | `/tickets`, `searchServerKnowledge` |
| 7 | Carte de joueur en image | Moyenne | 2–3 j | Nul | profil, `VoicePair`, mémoire |
| 8 | Campagne de clans hebdo narrée | Moyenne | 1 sem | Faible | clans, territoires vocaux |
| 9 | Hall of fame et « lore » du serveur | Moyenne | 2–3 j | Faible | réactions, `MemoryItem` |
| 10 | Rivalités automatiques | Fun | 2 j | Faible | duels, tribunal, `VoicePair` |

### Détail des fonctionnalités

#### 1. Accueil IA des nouveaux membres
- À l'arrivée, Nexus ouvre un fil privé (ou un message privé) avec 3 questions à boutons et menus : jeux joués, plateforme, créneaux habituels.
- Les réponses attribuent les rôles de jeux et, si le membre accepte la mémoire, deviennent des faits jeu, plateforme, horaire.
- Nexus termine par 2 suggestions concrètes : un clan qui joue aux mêmes jeux, un LFG ouvert ou des membres compatibles.
- **Critère :** un nouveau membre a ses rôles et une suggestion en moins de 2 min, sans action d'un modérateur.

#### 2. `/rattrapage`
- Résume ce qui s'est dit depuis le dernier message du membre (ou les 24 dernières heures), sur les salons qu'il peut voir et lire, en 5 à 8 puces avec liens vers les messages clés.
- Réponse éphémère. Plafond : 3 rattrapages par membre et par jour, 300 messages lus au maximum.
- Option : mettre en cache le résumé d'un salon pendant 30 min pour le partager entre membres.

#### 3. Planificateur de sessions
- « @Nexus trouve un créneau pour 5 sur Valorant cette semaine » : croise les faits horaire des joueurs du jeu et les heures de pointe vocales, propose 3 créneaux dans un sondage, puis crée l'événement Discord et les rappels pour le créneau gagnant.
- Nouvel outil `findTimeSlot` (lecture) + réutilisation de `createPoll`, `createScheduledEvent`, `createReminder` (écriture, avec confirmation).
- Fuseau horaire : `Africa/Porto-Novo` par défaut, configurable par membre.

#### 4. Tableau de bord santé de la communauté
- Page web servie par express (déjà dans les dépendances), protégée par connexion Discord (OAuth2) réservée aux admins.
- Indicateurs : membres actifs par jour et par semaine, rétention des nouveaux à 7 et 30 jours, heures de pointe texte et vocal, salons morts, temps vocal total, usage et coût de l'IA (AIUsage), sanctions par semaine.
- Rapport mensuel généré par DeepSeek à partir de ces chiffres agrégés uniquement : tendances, alertes, 3 recommandations. Publié dans le salon du staff.
- Nouvelle collection légère `DailyStats` (un document par jour) pour rester très loin de la limite M0.

#### 5. Tournois auto-organisés
- `/tournoi creer` : jeu, format (élimination simple ou poules), taille d'équipe, date. Inscriptions par bouton, tableau généré automatiquement, événement Discord et rappels.
- Résultats déclarés par capture d'écran : Nexus lit le score avec la vision, l'équipe adverse confirme par bouton ; en cas de désaccord, un organisateur tranche.
- Récompenses en XP, coins et XP de clan ; annonce narrée de la finale.

#### 6. Tickets assistés
- À l'ouverture d'un ticket, Nexus propose une réponse tirée de la base de connaissance, avec la source. Bouton « Ça répond à ma question » (ferme le ticket) ou « Parler à un humain » (prévient le staff).
- À la fermeture, résumé de 3 lignes enregistré dans les logs.
- Nexus ne promet jamais de sanction ni de remboursement.

#### 7. Carte de joueur en image
- `/carte [@membre]` génère une image avec niveau, rang, coins, clan, jeux, duo vocal préféré et titre de saison.
- Rendu local avec `@napi-rs/canvas` : aucune API payante. Phrase d'accroche sarcastique de Nexus en option (un appel IA court, en cache 24 h).
- Respecte les réglages de confidentialité (pas de duo vocal si suivi désactivé).

#### 8. Campagne de clans hebdo narrée
- Chaque lundi, Nexus annonce une « campagne » : 3 objectifs générés d'après l'activité réelle (tenir un territoire vocal X heures, gagner Y duels, finir Z missions).
- Chaque soir, un court bulletin narré de l'avancée ; le dimanche, le clan vainqueur reçoit un bonus d'XP de clan et un titre.
- Objectifs générés en JSON et bornés par le code (pas de récompense hors barème).

#### 9. Hall of fame et « lore » du serveur
- Un message qui dépasse un seuil de réactions (par défaut 10) est copié dans un salon `#hall-of-fame`.
- Nexus en tire une courte anecdote stockée comme `MemoryItem` de type `lore`, qu'il peut ressortir dans ses vannes (« comme la fois où Kevin a ragé en Bronze… »).
- L'auteur peut retirer son message du hall et du lore d'un clic.

#### 10. Rivalités automatiques
- Quand deux membres s'affrontent souvent (duels, tribunal, quiz), Nexus déclare une rivalité : bilan face à face, série en cours, trash-talk personnalisé à chaque nouveau duel.
- `/rivalite [@membre]` affiche le bilan. Chacun peut refuser d'être désigné rival.

---

## 3. Plan d'ajout — 5 phases

> Ordre conseillé : corriger les 2 restes, puis phases 1 à 3 (impact immédiat pour les membres), puis phase 4 (pilotage du serveur), puis phase 5 selon les envies de la communauté. Chaque fonction doit être activable dans `/config` et respecter les règles de sécurité et de confidentialité (consentement mémoire, pas de données sensibles, permissions vérifiées, actions sensibles avec confirmation).

### Phase 0 — Correctifs restants (prérequis)

- [ ] Tribunal : bouton « J'accepte le procès » pour le défendeur (TTL 2 min) ou modal de défense obligatoire avant transfert des 50 coins.
- [ ] `summarizeChannel` : vérifier `ReadMessageHistory` pour le demandeur.
- [ ] README : documenter le comportement par défaut de `mod_lien` désactivé.

### Phase 1 — Accueil & rétention (fonctions 1 et 2)

- [x] **Fonction 1 — Accueil IA des nouveaux membres** : DM/fill privé, 3 questions à boutons, attribution des rôles de jeux, faits mémoire (avec consentement), 2 suggestions (clan/LFG compatible).
- [x] **Fonction 2 — `/rattrapage`** : résumé éphémère depuis dernier message ou 24 h, salons visibles uniquement, 5–8 puces, plafond 3/jour et 300 messages, cache 30 min.
- Config : `accueil_ia`, `rattrapage` dans `/config ia`.

### Phase 2 — Planification & engagement (fonctions 3 et 10)

- [x] **Fonction 3 — Planificateur de sessions** : outil `findTimeSlot` (pics vocaux 14 j en heure de Cotonou + faits `horaire` de la mémoire), 3 créneaux proposés, réutilise `createPoll`/`createScheduledEvent`/`createReminder` existants.
- [x] **Fonction 10 — Rivalités automatiques** : modèle `Rivalry`, enregistrement à chaque verdict de tribunal, `/rivalite`, opt-out par membre, contexte de rivalité injecté dans le prompt du tribunal.
- Config : `planificateur`, `rivalites`.

### Phase 3 — Communauté & contenu (fonctions 6, 7 et 9)

- [x] **Fonction 6 — Tickets assistés** : suggestion KB à l'ouverture du ticket, résumé de fermeture en log, garde-fou « pas de sanction promise ».
- [x] **Fonction 7 — Carte de joueur** : `/carte`, embed riche (niveau/coins/clan/duo/saison), duo vocal masqué si opt-out. Rendu image canvas reporté (embed local sans dépendance lourde).
- [x] **Fonction 9 — Hall of fame** : seuil 10 réactions → salon `hall_of_fame_channel_id`, anecdote `lore` en `MemoryItem`, retrait en un clic par l'auteur ou un modo.
- Config : `tickets_ia`, `carte_joueur`, `hall_of_fame`.

### Phase 4 — Pilotage admin (fonction 4)

- [x] **Fonction 4 — Tableau de bord santé** : `DailyStats` (1 doc/jour), `/api/dashboard` (ADMIN_API_KEY, 30 j de JSON), rapport mensuel narré le 1er à 9h dans le salon staff/logs.
- Config : `dashboard` via `/api/dashboard` + rapport sous flag `recap_hebdo`.

### Phase 5 — Compétition avancée (fonctions 5 et 8)

- [x] **Fonction 5 — Tournois auto-organisés** : `/tournoi creer`, inscriptions boutons, bracket auto à la lancement, `/tournoi resultat` par l'organisateur. (Déclaration par capture/vision non implémentée — résultats déclarés manuellement.)
- [x] **Fonction 8 — Campagne de clans hebdo** : objectifs bornés (temps vocal + proxy XP), lancement lundi 18h, bilan dimanche 20h, +100 XP clan au gagnant. (Bulletins du soir non implémentés — version compacte.)
- Config : `tournois`, `campagne_clans`.

---

## 4. Amélioration transversale — formulations IA anti-répétition

> Ajouté le 30 nov. Objectif : que Nexus ne répète pas toujours les mêmes formulations (onboarding, quiz, récap, accueil) sans jamais casser la structure.

### Principe : structure fixe, formulation variable

- Les **questions, choix de boutons, catégories mémoire et gabarits** restent codés en dur — l'IA ne génère jamais de structure.
- Une fois par mois (cron), `LLMService.generateJSON` produit des **variantes de formulations** stockées dans `Setting` (`onb_questions_v1`, `quiz_intro_v1`, etc.).
- Au retour, **validation stricte** : JSON conforme, ≤3 questions, texte ≤120 car., `</` neutralisé. Sinon → fallback sur les formulations par défaut.
- L'IA indisponible ou réponse invalide → les textes par défaut servent toujours. Aucune fonctionnalité ne peut casser.

### Points d'application

| Surface | Ce qui varie | Ce qui reste fixe |
|---|---|---|
| Onboarding (`OnboardingService`) | L'accroche de chaque question | `key`, `category`, 5 boutons, flux |
| Quiz patch notes | Intro et formulation de la question | `answer`, `choices`, mécanique |
| Récap hebdo / ticket | Ton et transitions | Gabarit d'embed, données agrégées |
| Messages automatiques | Punchline d'accroche | `embedBuilder`, `allowedMentions` |

### Garde-fous

- Génération en `tier: 'chat'` (pas `smart`) — coût minimal, une fois/mois.
- `allowFallback: true` ici (contenu non sensible).
- Versionnage `v1` → `v2`… pour pouvoir revenir en arrière en cas de mauvaise variante.
- Jamais de formulation générée pour les **boutons** (customId, labels critiques) ni pour les **prompts système**.

## 5. Règles transverses (rappel)

- Chaque fonction **désactivée par défaut**, activable via `/config ia` ou `/config`.
- Actions d'écriture/modération : **confirmation par boutons** (`PendingActions`), permissions revérifiées à l'exécution.
- Données personnelles : consentement `memoryConsent`, jamais de faits sensibles, `allowedMentions: parse: []` sur les envois automatiques.
- Coûts IA : plafond journalier (`AI_DAILY_BUDGET_USD`), appels sensibles sans fallback (`allowFallback: false`), résumé/pagination limités.
- Aucune capture audio : le vocal reste **métadonnées uniquement**.
