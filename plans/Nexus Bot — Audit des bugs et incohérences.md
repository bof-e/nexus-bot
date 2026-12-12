# Nexus Bot — Audit des bugs et incohérences

*Dépôt bof-e/nexus-bot (discord.js 14.26, Node 22) · audit du 10 décembre 2026 · pour Elie*

## Méthode et limites

J'ai cloné le dépôt, lu l'essentiel de `src/` (événements, services, dépôts de données, modèles, commandes, serveur web) et vérifié par exécution ce qui pouvait l'être. Syntaxe de tous les fichiers : OK. Imports et exports nommés : aucun cassé. Tests : 4/4 passent, mais ils ne couvrent que `tournoi`.

**Vérifiés par exécution :** le capteur `PulseService` (rejet systématique), la persistance du tableau de tournoi, le gabarit cassé de l'onboarding, le décalage de niveau de `/carte`, les données de `quizData.json`, la forme des badges. Le reste vient de la lecture du code, sans Discord ni MongoDB réels : à confirmer en test pour les points marqués *(à vérifier)*.

**Légende :** 🔴 critique · 🟠 majeur · 🟡 moyen · ⚪ mineur. Chaque point : problème → correction.

## Les 10 correctifs à faire en premier

1. **D1** — le moteur d'initiatives ne décide jamais rien (capteur de présence cassé).
2. **A1** — aucun garde-fou `unhandledRejection` : une exception dans un bouton ou un collecteur peut tuer le bot.
3. **B14** — les résultats de tournoi ne sont jamais enregistrés (`markModified` manquant).
4. **C1** — l'historique IA stocke chaque échange en double et le résumé ne se déclenche jamais.
5. **B2** — le rôle VIP est vendu 500 coins mais n'existe pas dans la config.
6. **B1** — les rôles de niveau ne sont jamais attribués via l'XP de messages.
7. **A13** — les stats quotidiennes sont calculées sur les 10 premières minutes du jour suivant.
8. **E3** — `/rattrapage` met en cache un résumé par serveur et le sert à tous (fuite de salons privés).
9. **C7** — la base de connaissances perd 62 % de chaque morceau (`slice(0, 300)`).
10. **E1/E2** — escalades de privilèges (`/mod`, rôles à bouton, onboarding par nom de rôle).

## A. Fondations et robustesse

**A1 🔴 Aucun gestionnaire d'erreurs globales** (`src/index.js`). Rien pour `unhandledRejection` ni `uncaughtException`, alors que plusieurs chemins async ne sont pas protégés : boutons dans `interactionCreate`, écouteurs `collect` (pluie de coins, boss, coffre, quiz), `.then()` sans `.catch()` dans l'automod de `messageCreate`, `guildMemberAdd` sans try/catch. Sous Node 22, une seule de ces erreurs arrête le processus. → Ajouter `process.on('unhandledRejection'/'uncaughtException')` qui journalise, envelopper le routage des boutons et menus dans un try/catch, ajouter les `.catch` manquants.

**A2 🟠 Pas d'arrêt propre.** Pas de SIGTERM : le tampon d'XP de clan (vidé 1 fois/min), les sessions vocales en mémoire et les sessions de jeu sont perdus. Le vidage `flushDailyXP` efface le tampon avant l'écriture : un échec perd les données. → Sur SIGTERM, vider l'XP de clan, clore les sessions, détruire le client. Ne vider le tampon qu'après succès.

**A3 🟠 État uniquement en mémoire, perdu au redémarrage.**

- Sondages : `PollRepository.getActive()` n'est jamais appelé, donc après redémarrage plus de choix unique ni d'XP de vote.
- Salons vocaux temporaires (`tempChannels`) : plus jamais supprimés quand ils se vident.
- Boutons à collecteur (quiz, duel, pluie, boss, coffre) : « interaction échouée ».
- Cooldowns (`CooldownManager`, `/economie work`, `/rep`, `/coinflip`) remis à zéro, donc contournables en provoquant un redémarrage. → Rattacher les sondages actifs au `ready`, retrouver les salons temporaires en scannant la catégorie du hub, persister `lastWork` et les cooldowns économiques en base.

**A4 🟠 Fuite de salons vocaux temporaires** (`voiceStateUpdate`). Le salon est créé, puis `setChannel` échoue si le membre est parti entre-temps, et le salon n'est jamais enregistré ni supprimé. → try/catch qui supprime le salon, et enregistrer avant de déplacer.

**A5 🟡 Territoire vocal : N requêtes à chaque mute/unmute.** `_updateTerritory` appelle `findByMember` pour chaque membre à chaque changement d'état. → Utiliser le cache `_memberClanId`. Par ailleurs, avec des salons éphémères, un « territoire » n'a presque jamais de capture possible : revoir le concept.

**A6 🟡 Requête DB à chaque changement de présence.** `presenceUpdate` lit `notifications_enabled` pour tous les membres avant de vérifier si le jeu a changé. → Sortie anticipée, et cache TTL 30 s des paramètres (aussi pour `xp_multiplier`, lu à chaque gain d'XP).

**A7 🟡 Sessions de jeu en double.** `startSession` n'en ferme pas une déjà ouverte : après redémarrage (ancienne présence non mise en cache), des sessions restent ouvertes et gonflent les stats. → Fermer l'existante avant d'ouvrir.

**A8 🟡 Chemin « changement de jeu » incomplet.** Il ne lance pas la vérification des badges de jeu, contrairement à l'arrêt. → Factoriser une fonction `closeSession()` commune.

**A9 🟡 Badges de jeu.** `first_hour` et `marathon` (« 50 h cumulées ») testent le total d'un seul jeu, pas le cumul. `getHours()` utilise le fuseau du serveur, pas Africa/Porto-Novo. → Additionner tous les jeux, utiliser un helper de fuseau.

**A10 ⚪ Maps jamais purgées :** `_msgHistory` (anti-spam), `RateLimiter._dailyNotified`, `_dailySpend` (boutique), cooldown `/rep`. → Nettoyage périodique.

**A11 🟠 Salon IA verrouillé à vie.** Entre `RateLimiter.acquire` et le `try`, `cleanContent` construit une RegExp avec le pseudo du bot non échappé (ex. « Nexus (bot) » lève une SyntaxError), et le verrou du salon n'est jamais libéré. → Échapper le pseudo, englober tout après `acquire` dans try/finally.

**A12 🟡 Fuseaux horaires incohérents.** `node-cron` sans option `timezone` (UTC) alors que les commentaires et les heures calmes visent Cotonou (UTC+1) ; missions et usage IA en UTC ; clans et pouls en Cotonou ; badges en heure serveur. → `{ timezone: 'Africa/Porto-Novo' }` sur tous les crons et un seul helper de date.

**A13 🔴 Stats quotidiennes fausses** (`CronService._aggregateDailyStats`). Lancé à 00:10, il agrège le **nouveau** jour (10 minutes de données) : chaque ligne `DailyStats` est quasi vide, donc le tableau de bord et le rapport mensuel aussi. → Agréger la veille, ou mettre à jour toutes les heures.

**A14 🟠 Rapport mensuel sur deux mois.** `month.setDate(0)` donne le dernier jour du mois précédent, puis `new Date(y, m-1, 1)` recule encore d'un mois. → `start` = premier jour du mois précédent. Les sanctions ne comptent que les warns (le commentaire dit « warns + timeouts »).

**A15 🟡 Récap hebdo partiellement vide.** Les `aggregate` sur `InitiativeLog` comparent `sentAt` (Number) à un objet Date, sans cast Mongoose, donc résultats et types toujours vides. Les « duos de la semaine » utilisent le cumul de toute la vie. → `.getTime()`, fenêtre hebdomadaire.

**A16 🟡 Crons fragiles.** Giveaways : deux passes qui se chevauchent peuvent annoncer deux fois (marquer `ended` par `findOneAndUpdate` atomique). Rappels : marqués envoyés même si l'envoi échoue, et la mention est dans l'embed, donc **elle ne notifie personne** (mettre la mention dans `content`).

**A17 ⚪ Dette technique.** `winston-daily-rotate-file` jamais utilisé ; `.gitignore` mentionne un reste SQLite (`data/`) ; `config.ai.googleCse*` défini mais `WebSearchService` lit `process.env` directement ; types du bus jamais publiés (`message.activity`, `giveaway.ended`, `season.ended`, `patch.indexed`).

**A18 🟡 Serveur web** (`server.js`). `/leaderboard` est public, sans cache ni limite, agrège tous les utilisateurs à chaque appel et expose les pseudos. `ADMIN_API_KEY` n'est pas dans `.env.example`, la comparaison n'est pas à temps constant, la clé est stockée en localStorage. `/api/dashboard` interroge `DailyStats` sans `guildId`. → Cache 60 s, limite de débit, documenter la clé.

**A19 ⚪ `deploy-commands.js`** charge les commandes, donc `config`, qui quitte si `MONGODB_URI` manque alors que seuls TOKEN et CLIENT\_ID sont utiles. **`ephemeral: true`** (déprécié) subsiste à plusieurs endroits : passer à `flags`.

## B. XP, économie, progression

**B1 🔴 Rôles de niveau jamais attribués par l'XP de messages.** `tryAddMessageXP`, `claimDaily` et les missions appellent `addXP` sans `guild` ; seul l'XP de jeu le passe. De plus `_handleRoleReward` ne teste que le niveau exact (5, 15, 30) : un saut 4→6 ne donne rien. → Passer la guilde, et attribuer le rôle le plus élevé ≤ niveau atteint.

**B2 🔴 Rôle VIP vendu mais inexistant.** `boutique` lit `config.roles.vip`, qui n'existe nulle part (ni `ROLE_VIP_ID`). Le joueur paie 500 coins, reçoit le message de succès, aucun rôle, et l'achat « unique » l'empêche de réessayer. → Ajouter `ROLE_VIP_ID` (config + `.env.example`), refuser la vente si absent, rembourser en cas d'échec.

**B3 🟠 « Reset daily » détruit la série.** Il met `lastDaily = 0` ; au prochain `/daily`, l'écart est énorme donc la série retombe à 1 (le commentaire dit le contraire). → `lastDaily = now - cooldown`.

**B4 🟠 Courses critiques (double gain).** Lecture puis écriture non atomiques pour `/daily`, le cooldown d'XP de message (5 messages simultanés = 5 gains), `/economie work`, `/coinflip`. → `findOneAndUpdate` avec condition sur la date.

**B5 🟠 Cooldown mort et trop large.** La clé `poll` n'existe pas : la commande s'appelle `sond`, donc aucun cooldown, donc XP farmable (15 XP à la création + 15 au vote). Le cooldown `bourse` bloque aussi `marche` et `portefeuille`. → Renommer la clé, clé par `commande:sous-commande`.

**B6 🟠 Missions « messages » sous-comptées.** `progressMission('message')` n'est déclenché que lorsque le cooldown d'XP (60 s) passe : « 50 messages » demande 50 minutes d'écart. → Compteur séparé, indépendant de l'XP.

**B7 🟡 XP par message mal nommé et déséquilibré.** `xp.firstMessageDay` est en réalité l'XP de chaque message toutes les 60 s (jusqu'à 600 XP/h) contre un plafond de 60 XP/h en jeu. `/aide` annonce « +10 XP pour ton premier message de la journée ». → Renommer, rééquilibrer, aligner les docs.

**B8 🟠 Contrats de mercenaires non atomiques** (`ContractRepository`). `contributeXP` fait lire-modifier-sauver : mises à jour perdues, et double paiement possible si deux contributions terminent le contrat en même temps ; `enlist` peut inscrire deux fois. → `$inc` atomique puis `findOneAndUpdate({completed:false, xpGenerated:{$gte:cible}})`, et `$addToSet`.

**B9 🟠 Argent perdu sur contrats.** Remboursement à l'expiration impossible si le clan a été dissous (« Clan introuvable ») ; la dissolution n'annule pas les contrats. Publication : coins débités avant `create`, sans retour arrière. → Stocker `posterId`, annuler et rembourser à la dissolution, protéger la création.

**B10 🟠 Bourse manipulable.** Le prix baisse quand l'emoji est utilisé et est recalculé depuis la base ; le reset quotidien ajoute +5 % aux emojis inutilisés. Chaque occurrence d'emoji dans un message compte (2 écritures chacune) : on spamme pour faire chuter le prix, on achète, on attend le +5 %/jour. `sell` n'est pas atomique (double vente). Des emojis d'autres serveurs sont comptés. → Plafonner par message/utilisateur, vente atomique (`shares: {$gte}`), ne compter que les emojis du serveur, revoir le modèle de prix.

**B11 🟡 Transferts et achats non atomiques.** `/economie virement` (débit puis crédit), sans limite ni taxe, vers n'importe quel compte ; `addCoins` en upsert crée des utilisateurs sans `username` (affichés « undefined » dans le classement). → Compensation en cas d'échec, `findOrCreate`, plafond quotidien.

**B12 🟠 Farm d'XP par duels.** Gagnant +30 XP, perdant +10 XP, cooldown 30 s posé seulement après la fin : deux comptes d'un même joueur génèrent de l'XP en boucle. → Plafond quotidien par paire (données `Rivalry` déjà disponibles).

**B13 🟠 Récompense de tournoi exploitable.** `/tournoi resultat` accepte n'importe quel ID comme vainqueur (pas de contrôle de participant), sans minimum de joueurs ni cooldown : organisateur + compte secondaire = 150 XP + 100 coins à volonté. → Vérifier que le vainqueur est inscrit, exiger un minimum de joueurs, limiter par jour.

**B14 🔴 Tableau de tournoi jamais enregistré.** `bracket` est de type `Mixed` et `/tournoi match` modifie `match.winner` sur place sans `markModified('bracket')` (vérifié : le chemin n'est pas détecté). Les vainqueurs n'avancent jamais. Aussi : `debut` ne comprend pas l'exemple « samedi 20h » (ignoré en silence), `taille_equipe` n'a aucun effet, pas de démarrage automatique à `startsAt`. → `t.markModified('bracket')` avant chaque `save()`, valider la date, retirer ou implémenter les équipes.

**B15 🟡 Fin de saison non idempotente.** Deux appels rapprochés (ou un crash entre remise à zéro et incrément) écrasent le classement final par des zéros. `snapshot` charge tous les utilisateurs. Niveaux remis à zéro mais rôles conservés. → Verrou, incrémenter d'abord, définir la politique des rôles.

**B16 ⚪ `/carte` décalée d'un niveau.** Elle calcule `floor(sqrt(xp/100)) + 1` (vérifié : XP 100 → niveau 2 ici, 1 dans `/profil`) et affiche `xp % 100`. → Utiliser `levelFromXP` et `xpForNextLevel`.

**B17 ⚪ `/profil` : tous les badges en 🏅.** `getUserBadges` renvoie des objets de catalogue (champ `key`), `/profil` lit `b.badgeKey` (vérifié indéfini). → `b.key`. Le badge `undefeated` répète l'emoji dans son nom. `/inventaire` ne montre que les achats « uniques ».

**B18 ⚪ Pseudo réécrit en alternance.** `findOrCreate` reçoit tantôt `username`, tantôt `displayName` (`/profil`, `/daily`) et réécrit la base à chaque fois ; le Lore compare les exclusions au `username` mais stocke le nom affiché. → Une seule règle.

## C. IA et agent

**C1 🔴 Historique IA dupliqué, résumé mort** (`AIConversationRepository.push`). `$push` ajoute les messages, puis le code relit le document et rajoute les mêmes messages, avant de tronquer à 12 : chaque échange apparaît deux fois (la mémoire utile est divisée par deux). Le résumé exige ≥ 12 messages évincés alors que le tableau est plafonné à 12 : il ne se déclenche jamais. → Un seul `$push` avec `$slice: -12`, calculer l'éviction avant.

**C2 🔴 L'IA ne connaît pas la date.** `buildContextPrefix` n'injecte ni date ni fuseau : « demain 21h » donne un ISO faux pour `createScheduledEvent` et `createReminder`. → Injecter date et heure (Africa/Porto-Novo), et interpréter les ISO sans fuseau dans ce fuseau.

**C3 🟠 Budget IA non appliqué au chat.** `AgentService` n'appelle jamais `isOverBudget`. Plusieurs commandes appellent le LLM sans quota ni budget : `/recherche`, fact-check, résumer, traduire, `/rattrapage`, résumé de ticket, `/tribunal`. → Garde de budget centrale dans `LLMService` et quota par utilisateur.

**C4 🟠 `/quiz` classique : un appel LLM par message.** Pendant une question, chaque message du salon déclenche le juge IA : coût et latence. Deux bonnes réponses simultanées sont toutes deux récompensées (`answered` pas revérifié après l'await). La réponse de l'utilisateur est injectée dans le prompt du juge (« correct: true » possible). → Correspondance stricte d'abord, LLM seulement pour les cas plausibles, revérifier `answered`, quota.

**C5 🟠 Quiz flash cassé pour les QCM.** Le champ s'appelle `options`, le code lit `choices` : les choix ne s'affichent pas. `letterAnswer` est la première lettre du texte de la réponse (« v » gagne si la réponse commence par v). `includes(norm(réponse))` sur des réponses de 1-2 caractères (« S », « 4 », « 1 », 6 questions) valide presque tout message. → Afficher `options`, extraire la lettre de la réponse, correspondance par mot entier.

**C6 🟡 Quiz classique : menus et historique.** Premier `awaitMessageComponent` sans filtre de `customId` et jamais acquitté (« interaction échouée »), difficulté « optionnelle » en réalité obligatoire. Historique de tous les joueurs dans un seul `Setting` JSON réécrit à chaque question, question marquée « répondue » dès qu'elle est posée, indices cassés si `quizData.json` est réordonné. Vignette giphy invalide. 6 QCM ont une `answer` qui ne correspond pas exactement aux `options`.

**C7 🟠 Base de connaissances amputée** (`/kb ajouter`). Les morceaux font 800 caractères mais sont stockés avec `c.slice(0, 300)` : 62 % du contenu est perdu. L'option `fichier:` renvoie toujours une erreur. → Stocker `c` entier, retirer ou implémenter l'option.

**C8 🟠 Utilisateurs fantômes via les outils.** `getProfile` et `getMissions` font `findOrCreate(id, 'inconnu')` pour n'importe quel ID, avec parfois le pseudo du demandeur. → Lecture seule, sans création.

**C9 🟡 Prompt et confirmations.** Le prompt système ne cite pas `searchMemory`, `searchServerKnowledge`, `findTimeSlot`, mentionne un tag `<resultats_web>` jamais utilisé, et une citation n'est pas fermée. Le message de confirmation s'envoie avant le texte de la réponse. `PendingActions` fait `interaction.update` après l'exécution (> 3 s possible) : `deferUpdate` d'abord.

**C10 🟠 `ask-nexus` : intervalle « en train d'écrire » jamais arrêté en cas d'erreur** (le `clearInterval` n'est atteint qu'en cas de succès). Il passe aussi le pseudo de l'auteur du message ciblé comme interlocuteur et pollue l'historique partagé du salon.

**C11 🟠 Incohérence de confidentialité.** La mémoire interdit le repli vers un autre fournisseur, mais Hall of Fame, résumés de tickets, `/rattrapage`, fact-check et résumer envoient du contenu privé avec `allowFallback` par défaut (Gemini/OpenRouter). → Une politique unique, `allowFallback: false` pour le contenu privé.

**C12 🟠 Consentement mémoire non appliqué.** `/memoire desactiver` conserve les faits, et `searchMemory` (tiers), `findTimeSlot`, `searchAllUserFacts` et les suggestions LFG ne vérifient pas le consentement courant. → Filtrer sur `memoryConsent` ou purger au retrait.

**C13 🟡** `messageCreate` propose le consentement mémoire même quand `MEMORY_ENABLED=false`. **C14 ⚪** Sans clé Google/Serp, la recherche web repose sur l'API « Instant Answer » de DuckDuckGo, qui renvoie rarement des résultats. **C15 ⚪** Le modèle par défaut `deepseek-flash` est à vérifier chez le fournisseur *(à vérifier)*.

## D. Moteur d'initiatives (« Nexus vivant »)

**D1 🔴 Le Gouverneur ne décide jamais rien.** `PulseService.playingNow` utilise `client.presences` (n'existe pas en discord.js 14) et `presence.activities()` (c'est un tableau). `situation()` est donc rejeté à chaque appel (reproduit), et `decide()` fait `.catch(() => null)` puis `return`. Les 13 détecteurs, le scoring et les actions n'ont jamais tourné ; `/ai statut` affiche « capteur indisponible ». → Parcourir `guild.presences.cache` et lire `presence.activities` comme tableau.

**D2 🟠 `proposeDuel` ne peut pas s'exécuter, et le duel Gouverneur est injouable.** `executePlanned` ne passe pas `channel` au contexte : l'action se saute toujours. Dans `DuelService`, les deux boutons de choix sont envoyés en `followUp` au seul cliqueur (la cible) : le challenger n'en reçoit jamais. Le bouton « Accepter » n'expire jamais. → Passer le salon ; envoyer les choix par message éphémère à chaque joueur via une interaction propre ; ajouter l'expiration.

**D3 🟠 Exclusions inefficaces** (`InitiativeRepository.filterTargets`). Les opt-out sont combinés en `$or` : un utilisateur exclu d'un côté reste ciblé. → `$and`.

**D4 🟠 `lfgOrphan` ne retourne jamais rien.** `players: { $size: { $lt: 2 } }` est invalide (l'erreur est avalée). → `'players.1': { $exists: false }`. Le compte `players.length + 1` est aussi faux (le créateur est déjà dans `players`).

**D5 🟠 Famine dans la sélection.** Le meilleur candidat, déjà réservé (même `dedupeKey`), gagne à chaque passage et bloque les autres. `measureOutcomes` prend les 5 plus anciens : s'ils sont introuvables (salon supprimé), ils ne sont jamais marqués et occupent la file. → Filtrer les clés déjà réservées avant scoring, enregistrer un résultat d'échec.

**D6 🟡 Réveil du Gouverneur à chaque événement.** `NexusBus.on('any')` programme un tick pour tout événement (y compris `xp.gained` et `clan.xp`, à chaque message) : passage toutes les ≥ 20 s au lieu de 2 min, avec une douzaine de requêtes. → Liste blanche d'événements marquants.

**D7 🟡 Types suspendus sans retour.** Poids < 0,4 et mise à jour > 14 jours : un type suspendu ne produit plus de résultats, donc reste suspendu à vie. → Décroissance ou réactivation périodique.

**D8 🟡 Contenus et gabarits incohérents.**

- `territory.captured` utilise `f.oldTag`, jamais fourni : « **\[undefined\]** ».
- `story.beat` : « Il est ${day}h du matin » où `day` est le numéro de chapitre.
- `silence.quiz` promet « je lance », mais l'action `say` ne lance rien.
- Gabarits morts : `hot.xp_rush`, `raid.victory`, `badge.*`, `level.round`.
- Si `launchEvent` échoue, le candidat suivant n'est pas tenté.
- `clanLag` compare l'écart de la semaine au leader du jour.
- Le journal lit `doc.llm.used` périmé.
- `lfgNudge` : `customId` > 100 caractères possible pour les jeux à noms non ASCII (hacher).
- Le bouton d'exclusion bascule : un double clic réactive le ciblage.

**D9 🟡 Anti-rafale de l'Announcer inopérant.** Après envoi, l'entrée est supprimée, donc `lastSentAt` est perdu : la limite « 10 min par membre » n'existe pas (réelle : 60 s). → Conserver l'entrée.

**D10 🟡 Événements aléatoires.**

- Le planning repart de zéro à chaque démarrage (ignore `lastTriggeredAt`) : jamais déclenchés si le bot redémarre souvent.
- Deux minuteurs de multiplicateur XP (`/event start` et XP Rush) se coupent mutuellement.
- `/event start` n'est annoncé qu'en éphémère à l'admin, alors que la fin est publique.
- Un dépassement de budget coupe aussi les événements sans IA.
- `config.channels.general` n'existe pas.

**D11 🟡 Lore et récits.** « un membre » quand le membre n'est pas en cache ; items Hall of Fame bloqués en `pending` sans embeddings ; le boss d'une saga porte le pseudo d'un vrai membre, sans consentement.

## E. Modération, sécurité, vie privée, commandes

**E1 🟠 `/mod` : permissions et hiérarchie.** Toutes les sous-commandes exigent `ModerateMembers` : `ban`, `kick` et `clear` devraient exiger `BanMembers`, `KickMembers`, `ManageMessages`. Aucun contrôle modérateur contre cible (les outils IA, eux, en font un). `/warn add` pareil, et les avertissements ne sont pas écrits dans le salon de logs (seuls les timeouts le sont). → Permissions par sous-commande, `roles.highest`, `LogService` dans `warn`.

**E2 🟠 Escalade par les rôles.** `/reactionrole` laisse un détenteur de `ManageRoles` lier n'importe quel rôle (même administrateur) à un bouton. L'onboarding attribue le **premier rôle dont le nom contient** le choix (« pc », « league »…), potentiellement privilégié. → Contrôler position et permissions dangereuses, utiliser une table de correspondance explicite.

**E3 🔴 `/rattrapage` fuit des salons privés.** Le résumé est mis en cache 30 min par serveur et servi à tout membre : un membre qui voit des salons privés en expose le contenu aux autres. → Clé de cache par jeu de permissions, ou par utilisateur.

**E4 🟡 Automod.** `LinkModerator` supprime et journalise, puis `messageCreate` supprime et journalise encore (doublon). La regex exige un schéma (`discord.gg/xxx` passe). La liste blanche autorise tout sous-domaine (`sites.google.com`). Verdict `flag` silencieux sans salon de logs. `.then()` sans `.catch()`.

**E5 🟡 Tickets.** Seul le membre voit le salon : l'équipe n'y accède que si ses rôles ont déjà ce droit, la catégorie n'étant pas synchronisée. `ticket_claim` sans contrôle de permission. Double clic = deux tickets. Transcript limité à 100 messages et résumé envoyé à un fournisseur de repli.

**E6 🟠 Hall of Fame et paramètres sans commande.** `hall_of_fame_channel_id`, `clans_channel_id`, `staff_channel_id` et `suggestions_channel` sont lus mais **aucune commande ne les écrit** : le Hall of Fame est inopérant, les suggestions retombent sur le salon des mises à jour. En plus : course (plusieurs publications du même message pendant la latence LLM), `handleRemove` cherche le message source dans le salon du Hall (l'auteur ne peut donc pas retirer le sien), contenu copié dans le Lore sans consentement. → Ajouter `/config` pour ces salons, réserver avant de générer.

**E7 🟡 Tribunal.** Le plaignant écrit aussi l'argument de la partie adverse ; le prompt n'a pas de garde contre l'injection ; accusé de réception tardif possible (requêtes avant `update`).

**E8 🟡 Vocal et accueil.** `setOptOut` crée une session en asynchrone pendant que `/vocal confidentialite` supprime : une trace peut rester ; les événements du bus sont publiés pour les exclus ; le salon temporaire autorise `@everyone` à se connecter (écrase la confidentialité de la catégorie). Accueil en triple (salon, MP, onboarding), bots accueillis, variable `msg` inutilisée.

**E9 🟠 Onboarding : gabarit cassé** (`sendSuggestions`). Des backticks imbriqués transforment `/clan` en division et appel de gabarit : `ReferenceError: clan is not defined` (reproduit). Le `catch` ajoute une ligne de repli : message final redondant. → Échapper les backticks.

**E10 🟡 Clans.** Regex construite depuis la saisie (`findByName`, `LFGRepository.getActive`, onboarding) : plantage ou ReDoS → échapper. Le chef ne peut ni quitter ni transférer (le message promet un transfert qui n'existe pas), aucun nettoyage quand un membre quitte le serveur (pas de `guildMemberRemove`), pas de limite de membres, adhésion libre.

**E11 🟡 Sondages et giveaways.** `/sond` répond après 8 réactions séquentielles (risque > 3 s) : `deferReply` d'abord. Participation aux giveaways avec `push + save` concurrent (`$addToSet`). Compteur « Le Contre » compte les clics, pas les suggestions distinctes.

**E12 ⚪ Anime.** `/aniboard` interroge AniList utilisateur par utilisateur, sans cache ni délai maximal ; `/register` permet de lier le pseudo AniList de quelqu'un d'autre.

## F. Documentation et cohérence

**F1 🟠 `/aide` et le catalogue de l'IA divergent de la réalité.** `/aide` liste \~20 commandes sur \~45 et affirme « +10 XP pour ton premier message de la journée ». `NexusContextService` omet \~20 commandes (l'IA répond alors qu'elles n'existent pas) et décrit des fonctions absentes : salon renommé à la capture, salon vocal « privé », `/config salons vocaux`, `/coinflip` « XP et coins » (coins seulement). `/autopost recap` annoncé « classement XP » alors qu'il publie le temps de jeu.

**F2 🟡 Variables et doublons.** `.env.example` ignore `ADMIN_API_KEY`, `ROLE_VIP_ID` et les `INITIATIVE_*`. `/notif` et `/rappel` doublonnent `/autopost`, `/config verify` doublonne `/verify setup`. Version affichée « v2 » contre 2.2.0.

**F3 🟡 Tests.** Un seul fichier de tests (`tournoi`, logique de tableau) : rien sur l'XP, l'économie, la persistance, les crons ni les gabarits.

## Ce qui est sain

Structure claire (dépôts, services, modèles), `spendCoins` atomique, index d'unicité pour badges et achats, `$vectorSearch` avec repli, garde-fous de coûts du Gouverneur bien pensés (modes off/shadow/live), journalisation Winston propre. Le gros du problème est de l'intégration et de la persistance, pas de l'architecture.

## Plan de correction proposé

- **Lot 1 — bloquants (≈ 1 jour)** : A1, D1, B14, C1, B2, B1, A13, E3, C7, E9, A11.
- **Lot 2 — argent et équité** : B3, B4, B5, B6, B8, B9, B10, B12, B13, C5.
- **Lot 3 — sécurité et vie privée** : E1, E2, C11, C12, E4, E5, E6, E10.
- **Lot 4 — moteur d'initiatives** : D2 à D10, après validation de D1 en mode `shadow`.
- **Lot 5 — hygiène** : A3, A12, A18, F1, F2, tests automatisés.

Pour la suite, je peux écrire les correctifs d'un lot précis sous forme de plan prêt pour ton agent de codage, fichier par fichier.

---

## Point d'avancement — 10 décembre 2026

**État : non terminé.** Les corrections suivantes ont été implémentées, validées par `node --check` et `npm test` (4/4), puis poussées sur `main` :

- `f52e235`, `dabb000`, `1cc3ed4` : principaux bloquants des lots 1 à 3 (erreurs globales, XP, économie, contrats, permissions, confidentialité, initiatives).
- `ad48982` : duel Gouverneur, rapport mensuel, mémoire désactivée, affichage des badges, reprise des sondages actifs.
- `bd72b85` : participations aux giveaways atomiques, tirage unique, sondage acquitté avant les réactions, virement compensé.
- `234a6da` : moteur d'initiatives (famine de candidats, mesures impossibles, opt-out idempotent, journée Porto-Novo).
- `f59b4da` : arrêt propre, fermeture des sessions vocales/jeu, restauration des salons vocaux temporaires.
- `37fa985` et `c8dadb3` : budget IA central et confirmations IA acquittées avant les actions longues.

**Reliquat à poursuivre :** idempotence de fin de saison, refroidissements économiques restants (`coinflip`/réputation), règles de prix de la bourse, persistance complète des collecteurs d'événements, cache des notifications de présence, Hall of Fame (réservation/suppression/consentement), tribunal, confidentialité vocale/accueil, gestion complète des clans, documentation `/aide`/catalogue IA et vraie couverture de tests métier.

## Point d'avancement — 12 décembre 2026

**Reliquat traité.** Vérifié dans le code : B15 (verrou + incrément atomique + retrait des rôles de niveau), B4 (`Cooldown` persisté + `claimPersistent` pour coinflip/rep, `claimWorkCooldown`, `claimDailyIfAvailable`), B10 (prix depuis `BASE_PRICE`, reset plafonné, vente atomique `$gte`, emojis limités au serveur et par utilisateur), A6 (`getSettingCached` + sortie anticipée), E6 (`/config salon` pour les 4 salons, réservation `hof_msg_*` avant LLM, `handleRemove` avec canal source + repli mention, consentement mémoire), E7 (défenseur accepte et écrit sa défense via modal, prompt anti-injection, acquittement avant requêtes), E8 (overwrites hérités de la catégorie, accueil unique, bots ignorés, opt-out vocal avec clôture de session et purge).

Corrections appliquées dans cette passe :

- **A3 (collecteurs)** : nouveau modèle `ActiveEvent` + `RandomEventService._persist/_updateState/_unpersist` et `restoreActive()` — pluie de coins (participants persistés), quiz flash (question + récompenses), boss raid (HP + dégâts par joueur), coffre mystère (ouverture + récompense) sont rattachés après redémarrage avec le temps restant. Purge des sessions expirées au démarrage.
- **E10 (clans)** : `/clan transferer` (transfert atomique réservé au chef), `ClanRepository.MAX_MEMBERS = 30` appliqué à `/clan rejoindre`, `removeMember()` (promotion du premier membre si le chef part, dissolution si le clan se vide), nouvel événement `guildMemberRemove` (retrait du clan + remboursement des contrats à la dissolution), regex échappée dans `OnboardingService.sendSuggestions`.
- **F1** : `/aide` réécrit — les ~46 commandes réelles, XP corrigés (+5 XP / 2 min), version lue depuis `package.json`. `NexusContextService` complété (`/carte`, `/niveau`, `/inventaire`, `/economie`, `/rattrapage`, `/memoire`, `/tournoi`, `/rivalite`, `/stats`, `/evenements`, `/kb`, `/verify`) et descriptions fausses corrigées (`/coinflip` coins seulement, `/autopost recap` = temps de jeu, salons vocaux temporaires, `/config` réel).
- **F2** : `index.js` affiche la version du `package.json` (fini « v2 »), libellés `/autopost recap` alignés sur le contenu réel.
- **F3** : `test/levelCalc.test.js` (paliers, progression, rangs) et `test/dateTime.test.js` (fuseau Porto-Novo, bornes de jour, parsing ISO) — 17/17 tests verts.

Vérifications : `node --check` sur les 206 fichiers `src/` OK, `node --test` 17/17.

## Point d'avancement — suite (reliquat mineur)

- **Badge « Le Contre »** : `_dailyDownvotes` compte désormais les `suggestionId` **distincts** par jour (Set par `userId:date`) — fini le badge déclenché par des clics répétés sur la même suggestion.
- **`/aniboard`** : cache du classement par serveur (15 min, 50 membres max pour rester sous la limite AniList ~90 req/min) ; `/register` affiche un avertissement sur l'impossibilité de prouver la propriété du pseudo AniList.
- **Territoire vocal** : le suivi ne se limite plus aux salons temporaires — n'importe quel salon vocal du serveur peut être territoire, à condition que le clan dominant y rassemble **≥ 2 membres** (un clan solo ne « tient » plus rien). `rebuildTerritoryTracking()` reconstruit le suivi au démarrage (`ready.js`) : le crédit de clan ne s'interrompt plus après un redémarrage.
- **Bourse — vrai modèle offre/demande** : `EmojiStockRepository` réécrit. Les **trades** font bouger le prix (impact ∝ volume / float de 1000 parts, ±0,5 % par 1 % du float) ; l'usage ne sert plus qu'à fixer la **cible d'équilibre** quotidienne (prime plafonnée à +100 % de BASE_PRICE) vers laquelle le prix dérive de 15 %/jour. Fini la volatilité aléatoire et la prime de rareté gratuite. `/bourse` affiche le nouveau cours après chaque trade.
- **Tests** : `test/randomEvent.test.js` (`_quizMatcher` — normalisation, QCM, bots ; `_bossSnapshot` — Map→objet, fallback) et `test/repositories.test.js` (économie : `spendCoins` atomique, `claimDailyIfAvailable`, `transferCoins` limite+taxe ; `AIConversation` troncature MAX_HISTORY=12 et format d'historique ; `endSeason` idempotent) — **35/35 verts**.
- **Bug trouvé par les tests** : `_quizMatcher` ne re-trimait pas après suppression de la ponctuation (`'Paris !'` ≠ `'Paris'`) — corrigé.
- **Vérifié** : `deepseek-flash` est un nom de modèle valide chez DeepSeek (V4.1-Flash, doc officielle) ; `/carte` utilise bien `levelFromXP` ; les 4 `_resume_*` de collecteurs sont branchés sur `restoreActive()`.
