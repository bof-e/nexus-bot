# Nexus Bot — Plan d'évolution : un bot qui vit

*Pour Elie · 1er décembre 2026 · Lecture complète du dépôt `bof-e/nexus-bot` (commit `cd8145a`, environ 14 000 lignes de code hors données de quiz). Ce document est un plan : rien n'a été modifié dans le dépôt.*

## En bref

Nexus possède déjà presque tout ce qu'il faut pour être vivant : des signaux (messages, présence, vocal, XP, duels, clans), des mécaniques de jeu (événements, boss, quiz, LFG, contrats mercenaires, saisons), une personnalité écrite et une couche IA solide (budget, secours, outils, confirmation par boutons). Ce qui lui manque n'est ni une commande de plus ni plus d'IA. Ce qui manque, c'est de quoi relier ces briques.

Trois manques structurants :

1. **Il ne sent rien.** Il n'existe aucun bus d'événements et aucune mesure du rythme du serveur. Les événements aléatoires tirent des délais au hasard sans regarder si le serveur est en feu ou désert.
2. **Il ne décide rien.** Personne n'arbitre quand parler, quoi faire, vers qui, ni quand se taire.
3. **Il ne se souvient pas de ce qu'il a fait.** Aucun historique de ses initiatives : pas d'anti-répétition, pas d'apprentissage, pas de continuité.

Et un problème de crédibilité à régler avant tout : **7 missions sur 8 ne versent jamais leur récompense**, la plupart des montées de niveau ne sont annoncées nulle part, et les badges secrets se débloquent en silence. Ce sont autant d'occasions de parler gâchées.

**Ma proposition en une phrase :** garder tout ce qui marche, ajouter un système nerveux minuscule (un bus d'événements et un capteur de rythme), un seul décideur déterministe (le *Gouverneur d'initiatives*) qui peut choisir le silence, et une mémoire de ses propres interventions ; l'IA n'écrit que les phrases et, rarement, départage deux options.

Deux chiffres à retenir. Le vrai budget à protéger n'est pas l'argent : une initiative rédigée par DeepSeek coûte environ 0,0004 $ (600 tokens en entrée, 150 en sortie, aux tarifs codés dans `UsageTracker`), soit moins de 1 % du plafond de 1 $/jour même avec 25 initiatives. Ce qu'il faut protéger, c'est l'attention de la communauté. Et le plan tient en cinq phases, dont la première ne contient aucune fonction nouvelle.

## Ce que j'ai audité (et ce que je n'ai pas fait)

- **Lu en entier :** amorçage (`index.js`, `config`), les 6 événements Discord, `CronService`, `RandomEventService`, `XPService`, `ShadowBadgeService`, les dépôts User / Mission / Clan / Season / Badge / Game / Contract / AIConversation, toute la couche IA (`LLMService`, `AgentService`, `ToolRegistry`, `PendingActions`, `Features`, `RateLimiter`, `UsageTracker`, `prompts`), `MemoryService`, `VoiceTrackerService`, `OnboardingService`, `LFGService`, `RSSService`, les commandes duel, clan, lfg, tribunal, saison, missions, rattrapage, evenements, quelques outils IA, les modèles de données et les deux documents de plan déjà dans `docs/`.
- **Survolé, non audité :** bourse, boutique, tickets, commande giveaway, aniboard, autopost, reactionrole, verify, suggestion, mod/warn. Je ne m'en sers pas comme source de signaux, sauf mention « à vérifier ».
- **Code lu, pas exécuté :** je n'ai ni base de données ni jeton Discord. Tous les constats viennent de la lecture du code. `node --check` passe sur tous les fichiers de `src/` et `config/`.
- Le commit est unique dans mon clone (clone superficiel). Si le dépôt a avancé, le développeur relit chaque fichier avant de le modifier.

## A. Diagnostic

### A1. Ce qui fonctionne déjà bien (à ne pas toucher)

- **`LLMService`** : chaîne de secours DeepSeek → Gemini → OpenRouter, erreurs classées (solde, clé, transitoire), JSON forcé, indicateur `allowFallback: false` pour les données sensibles, délai dur de 30 s.
- **`UsageTracker` + `isOverBudget()`** : plafond quotidien en dollars déjà respecté par le récap, le quiz IA, le matchmaking et les événements.
- **`Features`** : interrupteurs persistants, désactivés par défaut, pilotés par `/config ia`.
- **`AgentService` + `ToolRegistry` + `PendingActions`** : boucle d'outils, permissions revérifiées à l'exécution, actions d'écriture soumises à confirmation, sorties d'outils encadrées comme données. C'est le bon modèle de sécurité et je le réutilise.
- **`MemoryService`** : consentement explicite, catégories partageables restreintes, vectoriel avec repli par mots-clés.
- **`VoiceTrackerService`** : métadonnées seulement, opt-out avec purge, TTL, paires de duos (`VoicePair`).
- **Les tâches DB (giveaways, rappels, sondages, expiration LFG, contrats)** survivent aux redémarrages : elles s'appuient sur la base, pas sur des minuteurs.
- **La matière première** : `RandomEventService` contient déjà cinq mécaniques réussies (XP Rush, pluie de coins, quiz flash, boss raid, coffre). Le boss raid avec butin au prorata des dégâts est excellent. Le pipeline RSS → patch note résumé → base de connaissance existe.
- **La persona** (`prompts.js`) est claire : rival gaming sarcastique mais fair-play, punchlines courtes.

### A2. Faiblesses vérifiées dans le code

1. **Pas de bus d'événements ; les événements métier ont peu de témoins.** `XPService.addXP` est de fait le hub (rôles de niveau, badges, contrats mercenaires, XP de clan, coins) et renvoie un tableau `events` (level-up, badge). Seuls `presenceUpdate.js` et `/daily` le lisent. `messageCreate.js` jette le retour de `tryAddMessageXP` ; quiz, duels, événements, sondages et missions font de même. Une montée de niveau obtenue en discutant ou en gagnant un duel ne produit aucune annonce.
2. **Missions : 7 sur 8 ne paient jamais.** `MissionRepository.progress()` renvoie les complétions, mais seul `claimDaily` les lit (et ne paie que `daily_daily`). Les appels de `tryAddMessageXP`, `presenceUpdate` (×2), `duel.js` (×5) et `quiz.js` (×2) ignorent le résultat. Bavard du jour, Duelliste, Culture G, Communautaire, Guerrier, Gamer et Régularité se complètent silencieusement, alors que `/missions` annonce « Récompenses automatiques à la complétion ». De plus la complétion n'est pas atomique (le `$inc` puis `completed: true` sont deux écritures) : deux messages simultanés pourraient doubler un paiement le jour où on le corrigera.
3. **Badges secrets silencieux et fragiles.** `ShadowBadgeService` renvoie `{ badge }` à chaque déblocage, mais ni `duel.js` ni `messageCreate.js` ne lisent ce retour : personne n'apprend jamais qu'il a gagné un badge secret. Le Fantôme repose sur une `Map` en mémoire mise à jour uniquement quand quelqu'un parle à l'IA : « 7 jours d'absence » n'existe que si le bot n'a jamais redémarré pendant 7 jours, ce qui est improbable sur un hébergeur qui redémarre.
4. **Événements aléatoires aveugles et volatils.** Cinq chaînes de `setTimeout` indépendantes, chacune avec son intervalle, sans coordination : un boss, un quiz et un coffre peuvent tomber dans la même heure. Aucun ne lit l'état du serveur (`lastTriggeredAt` est écrit, jamais relu). Tous pinguent `@here`. Les minuteurs et collecteurs de boutons vivent en mémoire : après un redémarrage, les boutons d'un raid en cours sont morts, et si un XP Rush est en cours, `xp_multiplier` reste à 2 jusqu'à la remise à zéro de minuit (et inversement, cette remise à zéro de minuit peut couper un rush lancé à 23 h 50).
5. **Deux bugs du boss raid.** Les récompenses de victoire appellent `XPService.addXP(uid, '?', …)`, or `UserRepository.findOrCreate` renomme le membre quand le pseudo diffère : **chaque participant d'un raid vaincu est renommé « ? » en base** (classements, récap). Et le coup fatal fait `collector.stop('defeated')` sans répondre à l'interaction : le joueur qui tue le boss voit « échec de l'interaction ».
6. **Territoires vocaux partiellement fonctionnels.** Le suivi n'existe que pour les salons temporaires du Hub (`tempChannels` en mémoire). Les minutes ne sont créditées qu'à l'occasion d'un événement vocal, et le départ du dernier membre efface le suivi sans créditer le reliquat. Une capture ne fait que renommer le salon en `[TAG] Territoire` (le nom choisi par son propriétaire est écrasé) : rien n'est annoncé publiquement.
7. **XP = niveau = classement de saison.** `endSeason` remet `User.xp` à 0 pour tous : les niveaux retombent, mais les rôles de niveau ne sont jamais retirés et l'XP de clan (`xpTotal`) n'est jamais remis à zéro. `/saison info` et `/saison top` lancent un `snapshot` complet (une écriture par membre) à chaque appel.
8. **Beaucoup d'état en mémoire** : minuteurs d'événements, collecteurs, `PendingActions`, procès en attente, sessions d'accueil, compteurs des badges secrets, `tempChannels`, anti-spam. Acceptable pour les choses de deux minutes, pas pour une initiative qui doit survivre à un redémarrage.
9. **Aucun capteur d'ambiance.** Le bot a l'intent des réactions mais aucun écouteur `messageReactionAdd` ; aucun compteur de messages par salon ou par heure ; aucune notion de « normal pour un mardi à 20 h ». L'interrupteur `vocal_proactif` (« annonce vocale proactive ») est déclaré dans `Features` et proposé dans `/config`, mais **aucun code ne le lit** : c'est une promesse sans consommateur, et la graine exacte de votre priorité.
10. **Bruit de présence.** `presenceUpdate` poste un embed pour chaque lancement, arrêt et changement de jeu de chaque membre, avec des phrases à tiroirs. C'est la source de bruit principale : toute initiative nouvelle devra être jugée contre ce bruit.
11. **Reste de dette** : `quiz.js` écrit `quizHistory.json` sur le disque local et utilise `console.*` ; aucun test automatisé ; `package.json` dit 2.2.0 alors que `DOCS_NEXUS.md` dit 2.3.

### A3. Services insuffisamment exploités

- **`VoicePair` / `VoiceSession` / `GameSession`** : lus seulement par `/vocal`, le récap et le matchmaking LFG. Ils disent pourtant qui joue avec qui, à quoi, à quelle heure : c'est le signal social le plus riche.
- **`ClanContract` (mercenaires)** : un mécanisme de mission payée par une entité, avec cible d'XP, durée, remboursement. Parfait pour qu'un clan en difficulté reçoive un contrat proposé par Nexus.
- **La base de connaissance de patch notes** : consommée seulement par le quiz IA, et seulement si `evenements_ia` est actif.
- **`LFGPost`** : les annonces qui expirent sans personne passent sans un mot ; aucun lien entre joueurs en ligne et LFG ouverts hors du moment de la création.
- **Saisons** : aucun accroche narrative (dernière ligne droite, remontada, podium).
- **`Giveaway`, `Poll`, `Reminder`** : des bornes temporelles déjà persistées, jamais exploitées comme occasions.

### A4. Problèmes de communication entre modules

- Les producteurs appellent directement les consommateurs ; ajouter un consommateur (une annonce, un compteur, une quête) oblige à modifier chaque producteur.
- Trois endroits calculent des récompenses différemment (`claimDaily`, `RandomEventService`, `duel.js`), avec des chemins d'XP qui contournent parfois `XPService` (le correctif « mission XP » d'un ancien commit n'a été appliqué qu'au `daily`).
- L'état est dupliqué entre mémoire et base sans règle (ex. `tempChannels` / `VoiceTerritory`).

### A5. Améliorations possibles sans ajouter de fonctionnalité

- Payer réellement les missions et annoncer niveaux, badges et badges secrets.
- Corriger le raid (pseudo, coup fatal) et restaurer un XP Rush après redémarrage.
- Crédit périodique du temps de territoire et annonce des captures.
- Découper les annonces : une seule voix pour les niveaux, au lieu de celle de `presenceUpdate` uniquement.
- Limiter le coût de `/saison` (snapshot au plus toutes les 10 minutes).
- Filtre bon marché avant `MemoryService.extract`, qui lance aujourd'hui un appel LLM après chaque réponse pour tout membre consentant.
- Taguer les appels IA par finalité dans `UsageTracker`, pour pouvoir plafonner la part « initiatives ».

### A6. Limites techniques à ne pas masquer

- **Hébergement.** D'après `docs/Plan_fonctionnalites_v2.md`, l'hôte est Render ; l'existence de `/health` suggère un ping de maintien en éveil. Un hôte qui s'endort ou redémarre est incompatible avec un bot qui doit « sentir » le serveur : les compteurs en mémoire repartent de zéro et, pendant un déploiement, deux instances peuvent coexister quelques secondes. Le plan en tient compte (délai de grâce après démarrage, verrous en base), mais **il faut un hébergement qui ne s'endort pas**.
- **MongoDB Atlas M0** (512 Mo) : tout ajout doit être petit et à durée de vie limitée. Les nouvelles collections prévues pèsent quelques Mo au plus.
- **Un seul serveur Discord.** `ready.js` utilise `guilds.cache.first()` et les salons sont des variables d'environnement globales. Je garde cette hypothèse et ne cherche pas le multi-serveur.
- **Intents privilégiés** (présence, membres, contenu) : valables sous 100 serveurs sans validation ; à ce stade sans conséquence.
- **Fuseau horaire.** Les `cron.schedule` utilisent l'heure du serveur ; la communauté est à Cotonou (UTC+1, `Africa/Porto-Novo`, déjà utilisé dans `VoiceTrackerService`). Toute règle d'heures calmes doit s'exprimer dans ce fuseau.
- **Aucun framework de test.** Je propose `node --test` (intégré à Node 20) sans nouvelle dépendance de production.

## B. Vision cible

### B1. Ce que Nexus devrait devenir

Un **joueur permanent du serveur**, pas un tableau de bord et pas un distributeur de notifications. Il a un rythme (il sait qu'un mardi à 19 h, 2 messages par heure, c'est mort), des rivaux (il remarque que deux membres s'affrontent), une mémoire (il se souvient du raid de mardi) et des manières (il charrie les situations, félicite les réussites, se tait quand ça discute). Cinq principes guident le reste.

1. **Observer avant de parler.** Chaque service publie ce qui vient de se passer ; un capteur en déduit l'ambiance du moment.
2. **Le silence est le comportement par défaut.** Nexus ne parle que si une occasion a un score qui dépasse un seuil, et le seuil monte quand il est fatigué ou quand les humains sont en pleine conversation.
3. **Une initiative = une occasion + une mécanique existante.** Il n'invente pas de fonctions : il déclenche, au bon moment, ce que le bot sait déjà faire (raid, quiz, LFG, contrat, XP Rush, félicitation).
4. **Le code décide, l'IA habille.** Seuils, plafonds, permissions et choix d'action sont du code déterministe et testable. Le modèle écrit la phrase, et départage au besoin deux options déjà autorisées.
5. **Tout est tracé et réversible.** Chaque décision (y compris « je me tais ») est enregistrée avec sa raison ; un mode « ombre » permet de voir ce que Nexus ferait sans qu'il parle.

### B2. Comment les services collaborent

Les services cessent de s'appeler entre eux pour les effets secondaires. Ils **publient des faits** sur un bus interne (`NexusBus`), et des abonnés réagissent. Les faits retenus, tous déjà produits quelque part dans le code : `xp.gained`, `level.up`, `badge.awarded` (avec le drapeau secret), `mission.completed`, `duel.finished`, `quiz.answered`, `clan.xp`, `territory.captured`, `voice.joined` / `voice.left`, `game.started` / `game.stopped`, `message.activity`, `event.finished` (raid, quiz flash, coffre…), `lfg.created` / `lfg.filled` / `lfg.expired`, `giveaway.ended`, `season.ended`, `patch.indexed`.

Règle d'or : **le bus est observationnel**. Il ne sert jamais à payer, débiter ou modifier un état de jeu (cela reste dans `XPService` et les dépôts). Un abonné qui plante est journalisé et ignoré : aucun effet de bord ne remonte vers le producteur. C'est ce qui évite « les dépendances incontrôlables » : le bus n'a pas de retour de valeur.

Exemple de chaîne complète : un membre termine sa mission hebdo « Guerrier » en gagnant un duel. `duel.js` appelle `XPService` (XP, coins, mission payée, badge « Combattant ») ; `XPService` publie `xp.gained`, `mission.completed`, `badge.awarded`, `duel.finished` ; `Announcer` fusionne les trois premiers en un seul message de félicitation ; `PulseService` enregistre que deux membres viennent de s'affronter pour la troisième fois en 24 h ; le Gouverneur, à son prochain passage, voit une rivalité chaude et peut proposer la belle.

### B3. Intelligence décisionnelle : vos 10 étapes, composant par composant

1. **Observer** : `NexusBus` + capteurs de `PulseService` (messages, auteurs distincts, vocal, jeux en cours).
2. **Comprendre le contexte** : `PulseService.situation()` produit un petit objet : heure locale, ambiance (désert / calme / normal / chaud) par rapport à la base de ce créneau, qui joue à quoi, état de la course des clans, derniers faits marquants, dernière initiative de Nexus.
3. **Repérer les occasions** : des **détecteurs** purs (fonctions sans effet ni IA) lisent la situation et renvoient zéro, une ou plusieurs occasions, chacune avec ses caractéristiques (pertinence, nouveauté, valeur sociale, bon moment).
4. **Imaginer plusieurs initiatives** : chaque occasion déclare 1 à 3 *actions candidates* parmi un catalogue fermé (ex. pour un silence : quiz flash, nudge LFG, simple relance).
5. **Évaluer** : score = poids du type appris × pertinence × nouveauté × bon moment × (1 − fatigue). La nouveauté vient de l'historique réel de ses interventions.
6. **Décider d'intervenir ou de se taire** : seuil θ (0,55 par défaut) ; il monte si les humains sont en pleine conversation ou si les deux dernières initiatives ont été ignorées. Le silence est enregistré avec sa raison.
7. **Choisir moment et salon** : les salons autorisés sont une liste blanche réglée par un admin ; les heures calmes sont 23 h–8 h à Cotonou ; l'envoi est planifié avec un délai aléatoire de 1 à 12 minutes pour que rien ne ressemble à une horloge.
8. **Exécuter avec les services existants** : une action est un petit adaptateur au-dessus d'un service (`RandomEventService`, `LFGService`, `ContractRepository`, `XPService`…). Elle déclare un niveau de risque et ne peut pas sortir de son périmètre.
9. **Observer les réactions** : 30 minutes après l'envoi, une mesure unique (réactions, réponses, clics, participants) donne un score de résultat.
10. **S'adapter** : un poids par type d'initiative et par salon évolue lentement (moyenne mobile bornée entre 0,3 et 1,5). Un membre peut demander à ne plus être ciblé.

Imprévisibilité : le délai, un léger bruit sur le seuil et un tirage pondéré entre les deux meilleures occasions rendent les interventions non périodiques, sans jamais franchir un plafond.

### B4. Familles d'initiatives (toutes bâties sur l'existant)

- **Réveiller** : le serveur est anormalement calme → quiz flash, nudge LFG, relance courte.
- **Surfer** : le serveur est anormalement chaud → raid, XP Rush, pluie de coins (au lieu de les tirer au hasard).
- **Reconnaître** : niveau, badge (y compris secret), streak 7/30 jours, victoire de raid, retour après absence.
- **Rassembler** : joueurs du même jeu sans LFG, LFG ouvert avec places libres, LFG orphelin.
- **Rivaliser** : duels répétés entre deux membres, course entre clans, contrat mercenaire proposé au clan en retard, capture de territoire.
- **Saisonnier** : dernière ligne droite de la saison, podium serré.
- **Actualité** : un patch note vient d'être indexé et au moins deux membres jouent à ce jeu → quiz de patch.
- **Mémoire** : rappel d'un fait marquant passé (« comme mardi »), sans jamais rien tirer de privé.

### B5. Personnalité et présence communautaire

La persona existe ; ce qui manque, c'est la variété et la continuité.

- **Cartes de registre** (dans `prompts.js`, pas de nouveau service) : *hype* (on surfe), *pique* (taquinerie), *fête* (réussite), *pince-sans-rire* (constat), *nostalgique* (référence à un événement passé). Le Gouverneur choisit le registre selon la famille.
- **Règle d'or du chambrage : on taquine les situations et les clans, pas les personnes.** Un membre n'est visé par une pique personnelle que dans une rivalité qu'il a acceptée (un duel accepté vaut consentement) ; jamais pour un échec subi seul, jamais pour du contenu privé.
- **Continuité : du « lore » structuré.** Nexus retient des faits publics issus de la base, pas de messages : qui a achevé tel boss, qui a perdu cinq duels d'affilée, qui a pris tel territoire, qui a fini deuxième de la saison. Ces faits sont déjà des données propres (pas de contenu libre, donc pas de coût d'extraction ni de risque de vie privée). Une initiative sur trois environ en cite un.
- **Humain avant frénétique.** Une intervention bien choisie vaut mieux que dix : plafond d'environ six initiatives publiques par jour, jamais plus d'une toutes les 40 minutes, jamais en heures calmes.

### B6. Le rôle exact de l'IA (et son coût)

- **Aucun appel IA pour décider qu'il y a une occasion** : détecteurs et score sont du code.
- **Appel de rédaction** : seulement pour les occasions qui ont déjà passé le seuil. Entrée : persona + registre + faits utiles (JSON de quelques lignes) + les deux dernières initiatives (anti-répétition). Sortie : une phrase courte validée par le code (longueur, aucune mention hors de celles fournies, aucune URL, français) ; sinon repli sur un gabarit écrit à la main.
- **Appel de choix** (rare) : quand deux occasions sont proches du seuil, une sortie JSON choisit entre des actions *déjà autorisées* ; les paramètres sont bornés par le code. Au plus un appel créatif toutes les 10 minutes et au plus 25 % du budget IA quotidien.
- **Gabarits d'abord.** Environ 70 % des initiatives utilisent des banques de phrases à variables (comme `randomResponses.js` aujourd'hui) ; le modèle sert les occasions fortes et les références au lore.
- **L'IA n'a aucun accès libre aux actions.** Elle ne reçoit pas d'outils. Les actions « de jeu » sont dans une liste fermée ; les actions de modération, de rôles, de salons ou de coins hors barème sont **hors de portée** (voir C6).

## C. Architecture proposée

Légende utilisée partout : **\[existe\]** le code le permet déjà ; **\[à renforcer\]** une amélioration de l'existant ; **\[nouveau\]** une nouvelle capacité ; **\[ambition\]** plus long terme.

### C1. Composants à conserver tels quels

`LLMService`, `UsageTracker`, `Features`, `AgentService` / `ToolRegistry` / `PendingActions` (le chemin « un humain confirme » reste le seul pour toute action administrative), `MemoryService`, `EmbeddingService`, `VoiceTrackerService` (sauf l'ajout d'événements), `OnboardingService`, `LFGService`, `RSSService`, `CooldownManager`, `RateLimiter`, les tâches cron adossées à la base (giveaways, rappels, sondages, LFG, contrats), les cinq mécaniques d'`EVENTS`, `UserRepository.getSetting` / `setSetting` pour les réglages.

### C2. Composants à renforcer

- **`XPService`** \[à renforcer\] : devient le point unique de paiement. Nouvelle méthode `progressMission(discordId, username, trigger, amount, guild)` qui paie XP et coins via `addXP`, puis publie sur le bus. `addXP` publie `xp.gained`, `level.up`, `badge.awarded`.
- **`MissionRepository.progress`** \[à renforcer\] : complétion atomique (une seule écriture `findOneAndUpdate({ _id, completed: false }, { completed: true })`, seul le gagnant paie).
- **`RandomEventService`** \[à renforcer\] : expose `launch(eventId, channel, params)` (aujourd'hui les `_run_*` sont privés et pilotés par minuteur) ; garde ses minuteurs comme *filet de sécurité* quand le Gouverneur est éteint ; persiste `xp_rush_until` ; n'utilise plus `@here` quand c'est le Gouverneur qui lance.
- **`ShadowBadgeService`** \[à renforcer\] : absence calculée depuis `User.lastMessageXP` (déjà persisté) ; chaque déblocage est publié sur le bus avec le drapeau secret.
- **`voiceStateUpdate` + `VoiceTrackerService`** \[à renforcer\] : publient `voice.joined` / `voice.left` ; le crédit de territoire passe en tâche cron d'une minute lisant l'état courant, et chaque capture est publiée.
- **`presenceUpdate`** \[à renforcer\] : publie `game.started` / `game.stopped` ; ses annonces de niveau disparaissent au profit de l'`Announcer` ; les annonces de jeu restent mais se regroupent au-delà de 3 en 10 minutes.
- **`messageCreate`** \[à renforcer\] : alimente les compteurs du capteur (O(1), en mémoire) après l'automodération.
- **`UsageTracker`** \[à renforcer\] : champ `purpose` (`chat`, `initiative`, `recap`, `memory`…) pour plafonner la part des initiatives.
- **`ClanRepository` / `Clan`** \[à renforcer\] : delta d'XP par jour (collection `ClanDailyXP`) pour savoir qui progresse et qui stagne.

### C3. Composants à refactoriser

- **Boss raid** : transporter le vrai pseudo (`interaction.user.username`) dans la Map des attaquants ; répondre au coup fatal (`deferUpdate` avant `stop`). Correctif de bug, pas de refonte.
- **`duel.js` → `DuelService`** \[nouveau, justifié en phase 5\] : extraire la logique de duel (143 lignes) pour que Nexus puisse proposer un duel avec un bouton. Les choix passent aujourd'hui par message privé avec repli silencieux sur un tirage au sort si les MP sont fermés : c'est un défaut de conception pour un duel organisé par le bot.
- **`/saison`** : `snapshot` au plus toutes les 10 minutes.
- **`quiz.js`** : retirer `quizHistory.json` (stockage local) et `console.*`.

### C4. Mécanismes de communication

- **`NexusBus`** : un `EventEmitter` Node enveloppé (environ 60 lignes). `publish(type, payload)` valide un schéma léger (type connu, champs requis), horodate, copie en superficie et appelle les abonnés dans un `try/catch`. Pas de file, pas de persistance, pas de retour de valeur.
- **Contrat de charge utile** : `{ type, at, guildId, actors: [discordId], clanIds: [], channelId?, data: {} }`. Les identifiants uniquement, jamais de contenu de message.
- **Abonnés** : `Announcer` (félicitations fusionnées, délai de coalescence de 60 s, au plus un message par membre et par 10 min), `PulseService` (compteurs), `InitiativeGovernor` (déclencheur : certains faits réveillent un passage anticipé, avec anti-rebond), `LoreService` (phase 4).

### C5. Nouvelles abstractions : strictement nécessaires, et pourquoi

Cinq, pas une de plus. Chacune a un test d'utilité : sans elle, le besoin ne peut pas être couvert proprement.

1. **`NexusBus`** : plus de dix producteurs dispersés ; sans bus, chaque nouvelle réaction oblige à modifier chacun (A2.1).
2. **`PulseService`** (capteur) : rien aujourd'hui ne mesure le rythme du serveur ; sans lui, « silence anormal » ou « pic d'activité » sont indétectables. Compteurs par tranche de 5 minutes en mémoire ; une base de référence par (jour de semaine × heure locale) en moyenne mobile, persistée (168 documents) ; une `situation()` calculée à la demande.
3. **`InitiativeGovernor`** : l'arbitre unique. Sans lui, chaque détecteur parlerait quand il veut (spam) et rien n'empêcherait deux déclenchements simultanés. Dossier `src/services/initiative/` avec `detectors/` et `actions/` auto-chargés comme `ToolRegistry` et `CommandLoader` le font (même convention, aucune déclaration à ajouter).
4. **`InitiativeLog` (+ `InitiativeStat`)** : la mémoire des décisions (envoyées, repoussées, silences) ; sans elle, ni anti-répétition, ni verrou entre redémarrages, ni apprentissage.
5. **`Announcer`** : la voix unique des reconnaissances (niveau, badge, mission) ; sans lui, trois modules posteraient les mêmes félicitations.

Le reste (cartes de registre, gabarits, lore) vit dans des fichiers existants (`prompts.js`, `randomResponses.js`) ou dans `MemoryItem` (nouveau type `lore`, sans vecteur).

### C6. Garde-fous (en code, pas en prompt)

Tous sont réglables dans `config/index.js` (bloc `initiative`) ; les valeurs ci-dessous sont les défauts de départ, volontairement prudents.

- **Mode** : `initiative_mode` = `off` (défaut) / `shadow` (journal seulement) / `live`. Réglé depuis `/config ia` (une option `mode` ajoutée à la fonction `initiatives`, pas de nouvelle commande).
- **Rythme** : au plus 6 initiatives publiques par jour, 2 par heure, 40 min d'écart minimum, 90 min par salon ; aucune entre 23 h et 8 h (Cotonou) ; **aucune dans les 10 minutes qui suivent un démarrage** (évite les rafales en cas de redémarrages en boucle).
- **Fatigue** : deux initiatives de suite ignorées (score de résultat < 0,2) relèvent le seuil de 0,10 pendant 24 h.
- **Anti-répétition** : une même clé (`type + cible`) ne peut pas revenir avant son délai ; une phrase quasi identique à l'une des 20 dernières est rejetée et remplacée par une autre variante.
- **Mentions** : jamais `@here`, `@everyone` ni rôle ; au plus trois membres nommés par initiative ; un membre nommé au plus une fois par 24 h et quatre fois par 7 jours ; `allowedMentions` explicite. Un membre qui active « ne plus me cibler » (nouveau booléen `User.initiativeOptOut`) n'est jamais nommé et n'est utilisé qu'en agrégat. Les membres qui ont désactivé le suivi vocal sont exclus de tous les signaux vocaux.
- **Salons** : liste blanche `initiative_channels` fixée par un admin (par défaut le salon `GCHANNEL_ID`) ; seuls des salons visibles par `@everyone` ; le salon IA dédié est exclu par défaut (Nexus y répond déjà à tout).
- **Trésorerie spontanée** : plafond quotidien de coins et d'XP distribués hors jeu normal (défaut 400 coins et 400 XP), comptés dans `InitiativeLog`. Les récompenses des événements restent celles du tableau existant ; aucune action ne peut créer un montant libre.
- **Interdits absolus** : avertir, mettre en sourdine, exclure, bannir, modifier des rôles ou des salons, lire des messages privés, citer un contenu de message. Ces actions restent derrière `PendingActions` avec confirmation humaine, comme aujourd'hui.
- **Verrous** : une réservation par document `InitiativeLog` avec index unique sur `dedupeKey` et expiration automatique ; elle protège des doubles déclenchements (minuteurs concurrents, deux instances pendant un déploiement).
- **Budget IA** : respect de `isOverBudget()` ; initiatives plafonnées à 25 % du budget quotidien ; en cas de dépassement, repli total sur gabarits.
- **Pannes** : chaque détecteur est dans un `try/catch` ; cinq échecs consécutifs le désactivent jusqu'au prochain démarrage avec une alerte dans le salon de logs. Une action qui échoue n'est pas rejouée (le délai de refroidissement s'applique quand même).
- **Transparence** : chaque initiative envoyée est doublée d'une ligne dans le salon de logs (`LogService`) disant pourquoi (type, score, signaux). `/ai statut` affiche le mode, les compteurs du jour, les trois derniers silences et leur raison.

### C7. Données (taille M0 : moins de 5 Mo en régime établi)

- **`InitiativeLog`** : `{ guildId, type, family, dedupeKey (unique, éparpillé), status: considered | shadow | scheduled | sent | skipped | failed, score, scoreParts, silenceReason, facts (petit objet), action, channelId, messageId, scheduledFor, sentAt, outcome: { reactions, replies, participants, score, measuredAt }, llm: { used, tokens }, createdAt, expiresAt (TTL 60 jours) }`. Les quasi-occasions (score ≥ la moitié du seuil) sont journalisées, plafonnées à 200 par jour.
- **`InitiativeStat`** : `{ key ('type:<id>' | 'channel:<id>'), weight, n, ewmaOutcome, updatedAt }`.
- **`PulseBaseline`** : 168 documents `{ dow, hour, msgEwma, authorsEwma, voiceEwma, samples }`.
- **`ClanDailyXP`** : `{ clanId, day, xp }`, TTL 45 jours.
- **`User`** : un booléen `initiativeOptOut`.
- **`MemoryItem`** : valeur `lore` ajoutée à l'énumération `kind`, sans vecteur, avec TTL.

### C8. Configuration

Bloc `config.initiative` (plafonds ci-dessus, `bootGraceMin`, `quietHours`, `timezone: 'Africa/Porto-Novo'`, `thetaDefault`, `llmShare`), variables facultatives dans `.env.example` ; réglages dynamiques par `Setting` (`initiative_mode`, `initiative_channels`, `ai_feature_initiatives`).

## D. Plan d'exécution

Ordre strict, une branche et une pull request par phase, comme dans le protocole du plan précédent : lire chaque fichier en entier avant de le modifier, `node --check` après chaque modification, lire les journaux de démarrage (un fichier invalide est ignoré silencieusement par les chargeurs), ne jamais changer les options ni les noms d'une commande existante, mettre à jour `README.md`, `DOCS_NEXUS.md`, `COMMANDES.md` et `.env.example` en fin de phase. Les tests utilisent `node --test` (Node 20) sur les fonctions pures et un scénario manuel sur le serveur de test (`GUILD_ID`) avec une base Atlas séparée de la production.

### Phase 0 — Remise en cohérence (3 à 4 jours, aucune fonction nouvelle)

**Objectif.** Que ce que Nexus promet déjà soit vrai, avant de bâtir dessus.

**Fichiers et modifications.**

1. `XPService.js`, `MissionRepository.js`, `messageCreate.js`, `presenceUpdate.js`, `duel.js`, `quiz.js` : ajouter `XPService.progressMission()` et remplacer les 11 appels directs à `MissionRepository.progress()` (message ×1 dans `tryAddMessageXP`, jeu ×2, duel ×5, quiz ×2, `claimDaily` ×2 pour `daily` et `streak_7`). La méthode paie via `addXP` (donc niveaux, multiplicateurs, XP de clan) puis `addCoins`, et renvoie les `events`. Rendre la complétion atomique dans `MissionRepository.progress` : seule l'écriture qui fait passer `completed` de faux à vrai déclenche le paiement.
2. `RandomEventService.js` : dans le raid, mémoriser `{ name, dmg }` par attaquant et appeler `addXP(uid, name, …)` ; appeler `await i.deferUpdate()` avant `collector.stop('defeated')`. Persister la fin du XP Rush dans `Setting` (`xp_rush_until`) et, à `init()`, soit réarmer le minuteur restant, soit remettre `xp_multiplier` à 1 si l'heure est passée. Faire en sorte que la remise à zéro de minuit ne coupe pas un rush encore actif (lire `xp_rush_until`).
3. `ShadowBadgeService.js` + `XPService.tryAddMessageXP` : renvoyer `prevMessageAt` (le `lastMessageXP` d'avant) ; le Fantôme se calcule sur cette valeur persistée au lieu de la `Map`, sans exiger de redémarrage évité. Les déblocages sont renvoyés à l'appelant (consommés en phase 1).
4. `SeasonRepository.snapshot` : ignorer l'appel s'il date de moins de 10 minutes (horodatage en mémoire).
5. `UsageTracker.record` : champ `purpose` ; `LLMService.chatCompletion` accepte un paramètre `purpose` (défaut `chat`) ; `MemoryService.extract` : ignorer les messages de moins de 25 caractères ou sans tournure à la première personne avant l'appel au modèle.
6. `quiz.js` : retirer `console.*` et `quizHistory.json` (remplacer par une clé `Setting` ou une petite collection TTL).

**Dépendances techniques.** Aucune nouvelle. L'ordre à l'intérieur de la phase compte : 1 avant tout le reste (il touche les mêmes fichiers).

**Risques de régression.**

- Double paiement d'une mission : couvert par la complétion atomique ; tester avec deux appels concurrents.
- **Inflation de coins** : en payant des missions jamais payées, on injecte davantage de coins (par exemple 100 à 200 XP et 75 à 150 coins pour une mission hebdomadaire). Les coins naissent déjà à 1 pour 5 XP. À surveiller la première semaine avec `/stats` ; les valeurs du catalogue ne changent pas. C'est une décision d'équilibrage qui vous appartient (voir G).
- Un rush en cours au moment d'un déploiement : tester le réarmement.

**Tests.**

- `node --test` : une mission atteint son objectif deux fois en parallèle → un seul paiement ; progression sans doublon après la complétion.
- Scénario manuel : envoyer 5 messages espacés (>60 s ou en abaissant `cooldownMessage` en dev), gagner un duel, répondre à un quiz : XP, coins et niveaux apparaissent.
- Forcer un raid, le vaincre à deux comptes : plus aucun pseudo « ? », le coup fatal ne montre pas d'échec d'interaction.
- Lancer un XP Rush, redémarrer, vérifier le multiplicateur avant et après l'échéance.

**Résultat attendu.** `/missions` dit vrai ; les raids ne corrompent plus les pseudos ; un redémarrage ne laisse plus de multiplicateur fantôme ; le coût mémoire de Nexus baisse.

### Phase 1 — Le système nerveux : bus, annonces, capteur (4 à 5 jours)

**Objectif.** Que chaque fait important ait un témoin, et que Nexus mesure le pouls du serveur. Toujours aucune initiative autonome.

**Fichiers.**

- Nouveaux : `src/services/NexusBus.js`, `src/services/Announcer.js`, `src/services/PulseService.js`, `src/database/models/PulseBaseline.js`, `src/database/models/ClanDailyXP.js`.
- Modifiés : `XPService.js` (publication de `xp.gained`, `level.up`, `badge.awarded`, `mission.completed`), `duel.js` (`duel.finished`), `quiz.js` (`quiz.answered`), `RandomEventService.js` (`event.finished`), `presenceUpdate.js` (`game.started`, `game.stopped` ; suppression de son annonce de niveau ; regroupement des annonces au-delà de 3 en 10 min), `voiceStateUpdate.js` (`voice.*`, `territory.captured`), `messageCreate.js` (compteur du capteur), `LFGService.js` / `CronService._closeExpiredLFG` (`lfg.*`), `ShadowBadgeService.js` (déblocages publiés), `ClanRepository.addXP` (écriture de `ClanDailyXP`), `ready.js` (initialisation), `CronService.js` (consolidation horaire de `PulseBaseline` ; crédit de territoire à la minute).

**Modifications concrètes.**

1. `NexusBus` selon C4. Tout appel est protégé : un abonné en erreur n'interrompt jamais le producteur.
2. `Announcer` : s'abonne à `level.up`, `badge.awarded`, `mission.completed`. Fusionne en 60 s les faits du même membre en un seul embed, poste dans `config.channels.gaming`, respecte `notifications_enabled` (comportement actuel de `presenceUpdate`). Les badges secrets sont révélés dans la même voix, avec une phrase dédiée (« le badge que tu ne savais pas chercher »). Plafond : un message par membre toutes les 10 minutes, le surplus étant mis en file puis fusionné.
3. `PulseService` : compteurs par salon autorisé et par tranche de 5 minutes (messages, auteurs distincts), compte vocal courant (lu depuis `VoiceTrackerService._live` hors opt-out), liste « qui joue à quoi » (lue depuis les présences en cache), XP de clan sur 24 h. Consolidation toutes les heures dans `PulseBaseline` (moyenne mobile, 4 semaines d'historique effectif). `situation()` renvoie `{ hourLocal, dow, mood, msgRate, baselineRate, authors, voice, playing: [{ game, n, users }], clanRace, lastFacts, lastInitiativeAt }`. Au démarrage, `lastMessageAt` vaut maintenant (on ne déclare jamais un silence juste après un redémarrage).
4. Territoires : une tâche cron d'une minute parcourt les salons temporaires suivis, crédite `TERRITORY_XP_PER_MIN` par minute écoulée **sans attendre un événement vocal**, publie `territory.captured` quand le clan dominant change, et ne renomme plus le salon du propriétaire (le nom d'origine est restitué ; le titre « \[TAG\] Territoire » devient un message plutôt qu'un renommage). Si c'est un choix de design à conserver, le garder derrière un réglage.
5. `/ai statut` : ajoute la section « Pouls » (ambiance courante, base du créneau, compteurs).

**Dépendances techniques.** Phase 0 terminée (le bus publie des paiements corrects). Rien d'externe.

**Risques de régression.**

- Latence de `messageCreate` : le capteur est O(1) et en mémoire ; aucune écriture en base par message.
- Doublons d'annonces entre `presenceUpdate` et `Announcer` : retirer l'ancienne annonce de niveau dans le même commit.
- Charge d'écriture de `ClanDailyXP` : une écriture groupée par minute plutôt qu'une par gain.

**Tests.**

- Unitaires : fusion de l'`Announcer` (3 faits en 60 s → 1 message), plafond par membre, `situation()` sur des séries de messages synthétiques (désert, normal, chaud).
- Manuel : monter de niveau par un message, un duel et un quiz : une annonce chacune, sans doublon. Capturer un territoire avec deux clans : annonce et crédit à la minute. Redémarrer : pas d'annonce ni de silence déclaré avant la fin du délai de grâce.

**Résultat attendu.** Chaque niveau, badge (y compris secret) et capture est annoncé une fois, proprement. `/ai statut` montre le pouls. Toujours aucune initiative spontanée.

### Phase 2 — Le Gouverneur en mode ombre (5 à 6 jours, puis 7 jours d'observation)

**Objectif.** Faire fonctionner tout le moteur de décision **sans qu'il parle**, et le calibrer sur la vie réelle du serveur.

**Fichiers.**

- Nouveaux : `src/services/initiative/InitiativeGovernor.js`, `.../voice.js` (cartes de registre et gabarits), `.../detectors/{milestone,comeback,silence,hot}.js`, `.../actions/{say,cheer,revealShadow}.js`, `src/database/InitiativeRepository.js`, `src/database/models/InitiativeLog.js`, `src/database/models/InitiativeStat.js`.
- Modifiés : `Features.js` (`initiatives`), `config/index.js` (bloc `initiative`), `commands/admin/config.js` (option `mode` pour `/config ia initiatives`), `commands/admin/ai.js` (section « Initiatives »), `ready.js`, `CronService.js` (passage du Gouverneur toutes les 2 minutes), `UserRepository`/`User` (booléen `initiativeOptOut`), `.env.example`.

**Modifications concrètes.**

1. **Interface d'un détecteur** : `{ id, family, cooldownMs, evaluate(situation, ctx) → Occasion[] }`, pur, sans appel réseau ni écriture. **Une occasion** : `{ type, dedupeKey, relevance, social, timingFit, targets: { users, clanIds, channelId }, facts, candidateActions: [{ action, params }], expiresAt }`.
2. **Interface d'une action** : `{ id, tier: 'social' | 'reward', cost: { coins?, xp? }, validate(params), dryRun(params), execute(params, ctx) }`. Seules les actions du dossier `actions/` existent pour le Gouverneur : une liste fermée.
3. **Boucle du Gouverneur** (toutes les 2 min et sur certains faits du bus, avec anti-rebond de 20 s) : vérifie mode, délai de grâce, heures calmes, plafonds ; appelle chaque détecteur ; calcule le score ; applique le seuil ; réserve la clé (insertion `InitiativeLog` avec index unique) ; planifie `scheduledFor = maintenant + 1 à 12 min` ; avant l'envoi, **revalide** l'occasion (la situation a pu changer) ; exécute ou, en mode ombre, écrit seulement dans le journal et le salon de logs : « j'aurais dit ceci dans #salon parce que… ».
4. **Détecteurs de départ, tous sans récompense** : *milestone* (niveaux ronds, streak 7/30, victoire de raid, badge), *comeback* (retour d'un membre absent depuis plus de 7 jours, d'après `lastMessageXP`), *silence* (ambiance « désert » durant 45 min dans une plage animée d'habitude, au moins deux membres en ligne ou en vocal), *hot* (ambiance « chaud », prépare la phase 3 ; en phase 2 il se contente de journaliser).
5. **Rédaction** : gabarits d'abord, appel IA seulement si le score dépasse 0,75, avec les deux dernières initiatives comme contre-exemples. Validation du résultat (longueur, mentions, URL, langue) puis repli sur gabarit. Tout appel est étiqueté `purpose: 'initiative'`.
6. **Mesure** : 30 minutes après l'envoi, une lecture du message (réactions, réponses) écrit `outcome` ; la phase 2 enregistre la mesure sans encore s'adapter.

**Dépendances techniques.** Phase 1 (bus, capteur, `Announcer`). `UsageTracker.isOverBudget()` doit être mis en cache 60 s pour ne pas relire la base à chaque passage.

**Risques de régression.** Faibles : le mode par défaut est `off` ; en `shadow`, aucun message public. Risque principal : une boucle qui s'emballe ; la limite de passages et le verrou en base la bornent. Vérifier que les passages ne s'empilent pas (un seul passage à la fois).

**Tests.**

- Unitaires (`node --test`) : score et seuil ; plafonds (jour, heure, écart, salon) ; heures calmes en fuseau Cotonou ; verrou (deux réservations de la même clé → une seule gagne) ; anti-répétition ; fatigue ; refus quand `initiativeOptOut` ; budget dépassé → gabarits seulement.
- Manuel : sept jours de mode ombre sur le vrai serveur. Critère de sortie : au moins 80 % des « j'aurais dit » jugés pertinents par un modérateur dans le salon de logs, et jamais plus de 6 par jour.

**Résultat attendu.** Un journal clair de ce que Nexus ferait, de ce qu'il choisit de ne pas faire et pourquoi. Passage en `live` avec les mêmes plafonds, sur les quatre familles sans récompense.

### Phase 3 — Des initiatives qui actionnent le jeu (6 à 8 jours)

**Objectif.** Relier les occasions aux mécaniques existantes, avec un budget d'attention maîtrisé.

**Fichiers.**

- Nouveaux détecteurs : `riseOfActivity` (surfer), `gamersConverge`, `lfgOrphan`, `clanLag`, `territoryWar`, `patchDrop`, `seasonHomestretch`.
- Nouvelles actions : `launchEvent` (raid, quiz flash, XP Rush, coffre, pluie via `RandomEventService.launch`), `lfgNudge` (message avec bouton « Créer le LFG » qui appelle `LFGService.createPost` avec le cliqueur comme propriétaire), `rallyClan` (message de ralliement + contrat mercenaire subventionné via `ContractRepository.create`, dans la trésorerie), `patchQuiz` (réutilise `_generatePatchQuiz`), `callout` (message de relance simple).
- Modifiés : `RandomEventService.js` (`launch(eventId, channel, params)` ; paramètre `ping: false`), `EventConfig` (le Gouverneur lit `enabled`, `channelId` et traite `minIntervalH` comme écart minimal entre deux événements du même type), `LFGService.js` (méthode de suggestion réutilisable), `ContractRepository` (création avec un « commanditaire » Nexus : paiement par la trésorerie, pas par le chef de clan, et remboursement nul).

**Modifications concrètes.**

1. Les **minuteurs d'événements existants restent comme filet** : si le Gouverneur est `off`, comportement actuel ; s'il est `live`, un événement activé peut être lancé par une occasion (le serveur est chaud) ou, à défaut, par le filet à son échéance maximale. L'administrateur garde la main via `/evenements` (activer, désactiver, forcer, salons).
2. Les `@here` disparaissent des événements lancés par le Gouverneur ; le message annonce l'événement sans ping (voir décision G.2 pour un rôle optionnel à s'abonner).
3. `clanLag` : un clan dont l'XP gagné sur 7 jours (`ClanDailyXP`) est inférieur à 60 % de celui du leader, qui n'a pas reçu de ralliement depuis 7 jours, déclenche un message de ralliement et, si la trésorerie le permet, un contrat de 300 coins maximum. Cooldown par clan : 7 jours.
4. `gamersConverge` : trois membres ou plus lancent le même jeu en 20 minutes sans LFG ouvert pour ce jeu → proposition avec bouton. Les noms ne sont affichés que pour les membres qui n'ont pas désactivé le ciblage ; les faits de rang ne sont utilisés que s'ils ont consenti à la mémoire.
5. Chaque action `reward` décompte la trésorerie du jour avant exécution ; refusée si le plafond serait dépassé.

**Dépendances techniques.** Phase 2 en `live` sans incident pendant une semaine ; `GameSession` / présences en cache pour `gamersConverge` ; l'index d'unicité sur `dedupeKey`.

**Risques de régression.**

- `RandomEventService` : la refonte de visibilité (`_run_*` appelés par `launch`) ne doit pas changer le comportement des événements existants ; test de non-régression pour les cinq événements via `/evenements forcer`.
- Collision de deux événements : le Gouverneur en autorise un seul actif à la fois (verrou « événement en cours » avec l'heure de fin connue).
- Le contrat subventionné ne doit jamais rembourser un chef de clan (aujourd'hui `_expireContracts` rembourse `ownerId`) : traiter le commanditaire Nexus à part.

**Tests.**

- Unitaires : conditions de chaque détecteur ; trésorerie ; un seul événement actif.
- Manuel (serveur de test, `initiative_mode = live`, plafonds abaissés) : provoquer un pic de messages et vérifier qu'un raid est lancé sans ping ; ouvrir un LFG sur un jeu et vérifier qu'aucun nudge ne double ; vérifier les logs de pourquoi.

**Résultat attendu.** Le serveur se sent animé : les événements arrivent quand l'ambiance s'y prête, les joueurs isolés sont rassemblés, les clans en retard sont relancés.

### Phase 4 — Mémoire, adaptation, personnalité (4 à 5 jours)

**Objectif.** Que Nexus apprenne ce qui plaît et se souvienne de ce qui s'est passé.

**Fichiers.** Nouveau : `src/services/LoreService.js`. Modifiés : `InitiativeGovernor.js` (poids appris), `voice.js` (cartes de registre complètes), `prompts.js`, `MemoryItem.js` (type `lore`), `CronService.js` (récap hebdomadaire enrichi), `commands/...` (bouton « Ne plus me cibler » sur les messages qui nomment un membre).

**Modifications concrètes.**

1. `LoreService` s'abonne à `event.finished` (raid : vainqueurs et meilleur attaquant), `season.ended` (podium), `territory.captured`, `duel.finished` (séries remarquables), `badge.awarded` (secrets compris). Il écrit des `MemoryItem` de type `lore`, **uniquement à partir de faits structurés** (identifiants, nombres, noms de jeu, noms de clan), jamais de texte de membre ; TTL 90 jours ; récupération par mots-clés (`$text`), sans vecteur ni coût d'embedding.
2. Le Gouverneur ajoute 0 ou 1 référence de lore à un tiers des initiatives (toujours vérifiée : pas de citation d'un membre en opt-out).
3. **Adaptation** : après chaque mesure, mise à jour de `InitiativeStat` par moyenne mobile exponentielle (poids de 0,3 à 1,5) par type et par salon. Un type dont le poids tombe sous 0,4 pendant 14 jours est suspendu et signalé dans le récap des logs.
4. **Récap hebdomadaire** : en plus des données actuelles, une courte section « ce que Nexus a fait, ce qui a marché, ce qu'il a arrêté » (agrégats, pas de contenu privé).
5. **Opt-out** : un bouton sur les messages qui nomment un membre positionne `User.initiativeOptOut`.

**Dépendances techniques.** Phase 3 stable ; au moins deux semaines de journal pour que l'adaptation ait un sens.

**Risques.** Sur-adaptation (le bot se tait parce que deux essais n'ont pas pris) : poids borné bas à 0,3, jamais zéro, et réexploration d'un type suspendu une fois par mois.

**Tests.** Unitaires : mise à jour des poids, bornes, suspension et réexploration ; absence de contenu de message dans le lore ; opt-out respecté partout. Manuel : un cycle complet raid → lore → référence dans une initiative suivante.

**Résultat attendu.** Nexus se répète moins, sait ce qui fonctionne sur ce serveur précis et peut faire un clin d'œil à ce qui s'est passé.

### Phase 5 — Ambitions (non planifiées en détail)

- **\[nouveau\] `DuelService`** : extraire `duel.js` pour que Nexus propose un duel avec bouton, et passer les choix en boutons éphémères dans le salon plutôt qu'en messages privés (l'échec silencieux vers un tirage au sort disparaît). Justification : les duels sont la rivalité la plus naturelle et la plus citée dans votre vision ; sans ce service, une « rivalité » reste un simple message.
- **\[ambition\] Campagnes de clans hebdomadaires** (déjà au plan `Plan_fonctionnalites_v2.md`, n° 8) : elles réutiliseront `ClanDailyXP`, `ContractRepository`, le capteur et le Gouverneur ; objectifs bornés par le code.
- **\[ambition\] Arcs narratifs** de plusieurs jours (un boss qui revient plus fort, nommé d'après le lore).
- **\[ambition\] Tableau de bord** de santé de la communauté (idée n° 4 du plan v2) ; les journaux `InitiativeLog` et `PulseBaseline` en sont les futurs capteurs.

## E. Priorisation

Classement par impact réel sur la vie du serveur, difficulté et nécessité. Je préfère huit améliorations profondes à trente changements superficiels : voici les huit qui comptent, dans l'ordre où je les ferais, et pourquoi.

1. **Payer les missions et corriger le raid (phase 0).** Impact élevé, difficulté faible, nécessité absolue. Un bot qui promet des récompenses et ne les verse pas ne peut pas ensuite prétendre animer la communauté. C'est aussi le plus gros gain de confiance pour le moindre effort.
2. **`NexusBus` + `Announcer` (phase 1).** Impact élevé, difficulté moyenne-faible, nécessaire. Rend visibles niveaux, badges, badges secrets et captures : c'est déjà la moitié des « félicitations spontanées », sans une ligne d'IA.
3. **`PulseService` (phase 1).** Impact élevé, difficulté moyenne, nécessaire. Sans mesure du rythme, « silence » et « pic d'activité » n'existent pas ; c'est ce qui sépare une initiative d'un message tiré au hasard.
4. **Le Gouverneur en mode ombre (phase 2).** Impact très élevé, difficulté moyenne-haute, c'est le cœur. Le mode ombre est ce qui rend l'ambition sûre : on observe avant de laisser parler.
5. **Détecteurs « Reconnaître » et « Réveiller » (phase 2).** Impact élevé, difficulté faible une fois le Gouverneur en place, aucune récompense en jeu.
6. **« Surfer » et « Rassembler » (phase 3).** Impact élevé : lancer le raid au moment où dix personnes parlent, ou transformer trois joueurs sur le même jeu en un LFG. C'est la rencontre entre les signaux de rythme et les mécaniques existantes.
7. **Persistance des événements en cours et territoires (phases 0 et 1).** Impact moyen, difficulté faible ; supprime les petits « bugs de vie » (boutons morts, multiplicateur fantôme, captures muettes).
8. **Mémoire et adaptation (phase 4).** Impact moyen à long terme, difficulté moyenne ; indispensable pour que Nexus reste agréable au bout de trois mois, mais inutile avant que le journal ait des données.

**Ce que je repousse volontairement :** `DuelService` et les rivalités automatiques (phase 5, refonte de `duel.js` non triviale, à ne faire que si la communauté réagit bien aux premières initiatives) ; le découplage XP / niveau / saison (décision de produit, voir G.1) ; le tableau de bord ; le multi-serveur ; tout nouveau slash command.

**Pourquoi pas l'IA d'abord ?** Parce que la qualité perçue ne vient pas de la sophistication du modèle mais de la justesse du moment et de la mesure. Un message juste au bon instant, écrit par un gabarit, bat un texte brillant envoyé à contretemps.

## F. Démonstration de la vision : douze situations

Chaque exemple indique les signaux, le raisonnement, les services mobilisés et le résultat visible sur Discord, ainsi que ce qui existe déjà. Les textes de Nexus sont des exemples de ton, pas du texte figé.

### 1. Les dix qui parlent en même temps → un raid sans prévenir personne

- **Signaux :** 9 auteurs distincts et un débit de messages à 2,3 fois la base d'un mardi à 20 h (Cotonou) depuis 8 minutes ; aucun événement depuis 3 h 40 ; `boss_raid` activé.
- **Raisonnement :** ambiance « chaude », famille *Surfer*, bon moment maximal, nouveauté élevée (le dernier raid date d'hier) ; score 0,78 > seuil. Envoi planifié 4 minutes plus tard, revalidé juste avant.
- **Services :** `PulseService` \[nouveau\], `RandomEventService.launch` \[à renforcer\], `XPService`.
- **Visible :** « Vous êtes neuf à parler en même temps. J'ai réveillé quelque chose dans la cave. » suivi du raid habituel, sans `@here`.

### 2. Le serveur est mort, mais quatre joueurs sont sur le même jeu

- **Signaux :** débit à 15 % de la base depuis 45 min un jeudi soir ; quatre membres en ligne dont trois sur Genshin ; aucun LFG ouvert.
- **Raisonnement :** deux candidates (quiz flash ou nudge LFG) ; le nudge a un meilleur score social et plus de pertinence ; un appel de choix n'est pas nécessaire.
- **Services :** capteur, présences, `LFGService` \[existe\] avec bouton « Créer le LFG ».
- **Visible :** « Trois Voyageurs sur Teyvat et zéro mot dans le chat. L'un de vous crée l'annonce ou je continue de vous regarder. » Un clic → vrai LFG, avec les suggestions de coéquipiers déjà codées.

### 3. Le Fantôme se révèle enfin

- **Signaux :** un membre revient après 9 jours (`lastMessageXP`), parle à Nexus ; badge secret débloqué.
- **Raisonnement :** aujourd'hui le déblocage est silencieux et non fiable ; avec le bus, c'est une occasion « Reconnaître » à fort impact.
- **Services :** `ShadowBadgeService` \[à renforcer\], `Announcer` \[nouveau\].
- **Visible :** « 👻 Le Fantôme est de retour après neuf jours. Badge secret débloqué. Tu m'as manqué. Un peu. Très peu. »

### 4. Un clan décroche → un contrat mercenaire offert

- **Signaux :** le clan \[NOC\] a gagné 38 % de l'XP du leader sur 7 jours (`ClanDailyXP`) ; trois de ses membres sont actifs cette semaine ; aucun ralliement depuis 7 jours ; trésorerie du jour intacte.
- **Raisonnement :** famille *Rivaliser* ; relance utile à la compétition. Action `rallyClan`, plafonnée à 300 coins.
- **Services :** clans, `ContractRepository` \[existe\] avec un commanditaire Nexus \[nouveau\], trésorerie \[nouveau\].
- **Visible :** « \[RAID\] vous a pris 1 200 XP d'avance cette semaine. \[NOC\], c'est un clan ou un club de lecture ? Contrat mercenaire de 300 🪙 ouvert pour qui voudra l'aider à remonter. »

### 5. Un duel à trois : la belle

- **Signaux :** deux membres ont fini trois duels en 24 h avec un bilan de 1–1 ; aucune initiative sur cette paire depuis 48 h.
- **Raisonnement :** rivalité chaude entre deux joueurs qui ont tous deux accepté des duels (donc consentement au chambrage) ; score social fort.
- **Services :** `duel.finished` sur le bus \[nouveau\], `DuelService` \[nouveau, phase 5\]. Sans lui : un simple message qui nomme les deux et suggère `/duel` \[existe\].
- **Visible :** « Trois duels en vingt-quatre heures, un partout. Je ne dors plus. Quelqu'un relève la belle ? » avec un bouton « Relever ».

### 6. Une série de sept jours

- **Signaux :** `claimDaily` qui atteint 7 ; badge « Fidèle » ; mission hebdo « Régularité » enfin payée.
- **Raisonnement :** reconnaissance simple, un seul message fusionné par l'`Announcer`, aucun score nécessaire.
- **Services :** `XPService`, `BadgeRepository`, `MissionRepository` \[à renforcer\].
- **Visible :** « 🔥 Sept jours d'affilée, +200 XP, badge Fidèle. Je le dis une fois : respect. »

### 7. Un patch tombe et deux membres y jouent

- **Signaux :** `patch.indexed` pour Warframe il y a 2 h ; deux membres lancent le jeu ; `evenements_ia` actif ; budget disponible.
- **Raisonnement :** famille *Actualité* ; le quiz sur patch existe déjà, mais est aujourd'hui tiré au hasard parmi tous les quiz flash ; ici il est déclenché pour une raison.
- **Services :** `RSSService` \[existe\], `_generatePatchQuiz` \[existe\], Gouverneur \[nouveau\].
- **Visible :** « Le patch Warframe est tombé il y a deux heures. Qui l'a lu ? Quiz éclair. » avec les 30 secondes habituelles.

### 8. Une capture de territoire vocal

- **Signaux :** après le crédit à la minute, le clan \[VOID\] devient dominant dans un salon tenu par \[ZEN\].
- **Raisonnement :** fait déjà détecté dans le code mais jamais dit ; l'annonce crée une riposte.
- **Services :** `voiceStateUpdate` / cron \[à renforcer\], `VoiceTerritory` \[existe\].
- **Visible :** « \[VOID\] vient de prendre le salon de \[ZEN\]. Dix minutes pour réagir. »

### 9. La dernière ligne droite de la saison

- **Signaux :** 46 h avant la fin de saison, le deuxième et le troisième du classement sont séparés de 140 XP.
- **Raisonnement :** famille *Saisonnier* ; moment fort et rare ; le Gouverneur propose deux actions (XP Rush de 30 min ou simple annonce) et un appel de choix tranche si le score est limite.
- **Services :** `SeasonRepository` \[existe\], `RandomEventService`.
- **Visible :** « Le podium se joue à 140 XP. Un XP Rush de trente minutes commence dans deux minutes. Je ne dis pas pour qui je suis. »

### 10. Un nouveau reste muet

- **Signaux :** arrivé il y a 3 jours, onboarding terminé avec consentement mémoire (jeu : Valorant, créneau : soir) ; aucun message ; un LFG Valorant ouvert avec deux places.
- **Raisonnement :** retenir un nouveau vaut plus qu'une taquinerie ; une seule mention, une seule fois, et seulement parce que le membre a consenti.
- **Services :** `OnboardingService` / `MemoryService` \[existent\], `LFGPost`.
- **Visible :** « Bienvenue, tu m'avais dit Valorant le soir. Il reste deux places dans un LFG ouvert ce soir. »

### 11. Le raid est vaincu : l'épilogue

- **Signaux :** `event.finished` d'un raid ; le meilleur attaquant est aussi quelqu'un qui a perdu cinq duels d'affilée mardi (fait de lore structuré).
- **Raisonnement :** une occasion *Mémoire* avec registre « pique » ; le membre a gagné et le trait est un clin d'œil à un fait public.
- **Services :** `LoreService` \[nouveau, phase 4\], `badge.awarded` (Skill Issue Certifié) \[existe, silencieux\].
- **Visible :** « Le Void Dragon est tombé. MVP : Koffi, 74 dégâts. Le même Koffi qui avait perdu cinq duels mardi. Le karma existe. »

### 12. Un giveaway sans participants

- **Signaux :** une minute avant la fin, 1 participant ; le salon est animé.
- **Raisonnement :** une action légère (`callout`) à fort retour : un rappel, pas un cadeau.
- **Services :** `Giveaway` \[existe\], capteur.
- **Visible :** « Giveaway : 60 secondes, un participant. Je prends ça comme un défi personnel. »

**Ce que les douze montrent.** Neuf sur douze n'exigent aucune nouvelle fonction de jeu : elles actionnent ce qui existe. Trois (rivalité, lore, contrat subventionné) demandent une petite capacité supplémentaire, justifiée ci-dessus. Aucun ne se déclenche sur un minuteur : tous partent d'un fait ou d'un écart par rapport à la normale, et chacun est refusé si l'un des plafonds est atteint.

## G. Décisions à trancher avant ou pendant le chantier

Ce sont des choix de produit qui ne sont pas techniques ; je donne mon avis pour chacun.

1. **Saison, niveau et XP de clan.** Aujourd'hui la fin de saison remet l'XP à zéro, donc les niveaux aussi, mais pas les rôles ni l'XP de clan. *Ma recommandation :* ne rien changer maintenant, noter la limite, et décider plus tard entre (a) une XP de saison séparée de l'XP à vie, ou (b) conserver le reset et retirer les rôles de niveau en fin de saison.
2. **Les `@here` des événements.** Ils réveillent tous les membres en ligne à chaque événement. *Recommandation :* pas de ping lorsque le Gouverneur lance ; si vous voulez une notification, créer un rôle « Alertes Nexus » qu'on s'attribue (le bot a déjà `/reactionrole`).
3. **Activer le mode ombre sur le vrai serveur pendant sept jours.** *Recommandation :* oui, c'est la seule façon de calibrer des seuils sur le rythme réel (Cotonou).
4. **Salons autorisés.** Un seul au départ (le salon gaming), puis élargissement. Le salon IA est exclu par défaut.
5. **Trésorerie spontanée.** 400 coins et 400 XP par jour au départ. À ajuster quand vous aurez vu le débit réel d'initiatives.
6. **Taquinerie.** La règle proposée (situations et clans, personnes seulement si rivalité acceptée) est-elle la bonne limite pour votre communauté ?
7. **Hébergement.** Le plan suppose un hébergement qui ne s'endort pas. Si l'hôte est un plan gratuit avec mise en veille, la vie du bot sera intermittente quoi qu'on fasse.
8. **Rétroactivité des missions.** Je recommande de ne pas payer rétroactivement les missions déjà complétées avant la correction.

## Pour qu'un développeur démarre lundi

1. Lire le dépôt, ce document et `docs/Nexus_Bot___Plan_de_modernisation_IA.md` (conventions CommonJS, services en instance unique, repositories, `discordId`, `Setting` pour les interrupteurs, `MessageFlags.Ephemeral`, pas de `console.*`).
2. Créer la branche `phase-0-coherence` et traiter dans l'ordre : `XPService.progressMission` et complétion atomique → raid → persistance du XP Rush → fantôme sur `lastMessageXP` → throttle de `/saison` → étiquette `purpose` et filtre de `MemoryService.extract`.
3. Ouvrir une pull request par phase ; la phase 1 ne démarre que quand les tests de la phase 0 passent et que `/missions` dit vrai sur le serveur de test.
4. Garder le Gouverneur en `off` par défaut, puis `shadow`, puis `live` seulement après la revue des sept jours.
5. En cas d'écart entre ce plan et le code (un fichier a changé, un nom diffère), le signaler dans la pull request plutôt que de deviner.
