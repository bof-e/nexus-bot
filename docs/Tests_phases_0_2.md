# Recettes de test — Phases 0 à 2

> Chaque recette indique : prérequis, étapes, résultat attendu, et le cas limite à surveiller.
> Flags à activer au préalable : `/config ia accueil_ia true`, `rattrapage true`, `planificateur true`, `rivalites true`.

## Phase 0 — Tribunal validé

| # | Recette | Attendu |
|---|---|---|
| T0.1 | `/tribunal @B litige:"Qui a cassé le PC" argP:"C'est lui" argD:"C'est toi"` | Message public avec embed PROCÈS INTENTÉ + boutons **J'accepte / Je refuse**, mention de @B |
| T0.2 | Cliquer **J'accepte** avec le compte B | Message devient « Le tribunal délibère… » puis VERDICT ; 50 coins transférés si gagnant explicite |
| T0.3 | Cliquer **Je refuse** avec B | « Procès refusé », aucun verdict, aucun transfert |
| T0.4 | Cliquer avec un **troisième compte** C | « Ce choix appartient au défendeur » |
| T0.5 | Laisser expirer 2 min puis cliquer | « Délai dépassé — procès caduc » |
| T0.6 | Relancer `/tribunal` dans les 5 min | « Laissez le juge souffler » (cooldown) |
| T0.7 | `/tribunal` contre soi-même ou un bot | Refus immédiat |
| T0.8 | Deux `/tribunal` simultanés dans le même salon | Un seul passe (cooldown posé au defer) |

**Cas limites** : défendeur qui quitte le serveur avant d'accepter (bouton → erreur Discord gérée) ; message du procès supprimé avant clic (update échoue → verdict posté en fallback `channel.send`) ; plaignant sans profil (gagnant = `findOrCreate` avant transfert).

## Phase 1 — Accueil IA + /rattrapage

| # | Recette | Attendu |
|---|---|---|
| T1.1 | Faire rejoindre un **second compte** | DM de bienvenue puis DM Nexus « Quel(s) jeu(x)… » avec 5 boutons |
| T1.2 | Cliquer un jeu → question plateforme → créneaux | 3 DM successifs, réponses enregistrées |
| T1.3 | À la fin : question mémoire « Oui/Non » | Si oui : `/memoire voir` liste les faits `jeu/plateforme/horaire` après ~5 min (vectorisation) |
| T1.4 | Rôles | Le compte reçoit le rôle dont le nom contient le jeu choisi (crée un rôle « Valorant » de test) |
| T1.5 | Suggestions finales | DM « Tu es prêt ! » avec LFG ouvert ou `/lfg creer` + `/clan` |
| T1.6 | Cliquer un bouton d'accueil avec un **autre compte** | « Ces questions sont pour le nouveau membre » |
| T1.7 | Nouveau membre sans DM ouverts | Pas de crash (log debug), onboarding abandonné proprement |
| T1.8 | `/rattrapage` | Embed éphémère « Rattrapage » listant les messages depuis ton dernier message ou 24 h |
| T1.9 | `/rattrapage` ×4 dans la journée | 4e fois → « 3 rattrapages aujourd'hui » |
| T1.10 | Salon privé (sans ViewChannel) | Exclus du résumé |
| T1.11 | Membre qui vient de parler (< 1 min) | « Tu viens de parler — rien à rattraper » |

**Cas limites** : faits onboarding `pending` → visibles seulement après le cron de vectorisation ; texte avec `</` dans les messages → neutralisé ; plus de 300 messages → tronqué aux plus récents ; DM Nexus fermé en cours de route → session expirée proprement.

## Phase 2 — Planificateur + Rivalités

| # | Recette | Attendu |
|---|---|---|
| T2.1 | `@Nexus trouve un créneau pour 5 sur Valorant cette semaine` | Outil `findTimeSlot` appelé → 3 créneaux en heure de Cotonou basés sur pics vocaux + faits `horaire` |
| T2.2 | `/rattrapage` puis planificateur sans flag | « planificateur pas activé » |
| T2.3 | `/tribunal` A vs B, verdict → `/rivalite` | Bilan 1 affrontement, 1 victoire pour le gagnant |
| T2.4 | 3 tribunaux A vs B (même gagnant) | `series` = gagnant, `seriesCount` = 3 ; verdict suivant contient la rivalité dans le prompt |
| T2.5 | `/rivalite @B` puis **Refuser** | Bouton → « Rivalité désactivée » ; `/rivalite` ne la liste plus ; plus de trash-talk au prochain tribunal |
| T2.6 | `/rivalite` sans rivalité | « Aucune rivalité pour l'instant » |
| T2.7 | Tribunal avec égalité (`gagnant: egalite`) | `encounters` +1, pas de victoire, série inchangée |
| T2.8 | `findTimeSlot` sans sessions vocales ni faits | Fallback « pics vers 20h-22h », créneaux J+1/J+2/J+5 |

**Cas limites** : `recordMatch` utilise read-modify-write (pas de pipeline) → pas d'échec à l'insert ; ids triés (`userA < userB`) → la même paire dans l'ordre inverse partage le même document ; opt-out des **deux** côtés filtré dans `listFor` ; heure de pointe calculée en `Africa/Porto-Novo` même si le serveur Render est en UTC.

## Vérifications transverses

- [ ] `node --check` sur tous les fichiers touchés
- [ ] `/ai statut` → provider + secours
- [ ] Logs Render : `[Agent]` montre les outils appelés (`findTimeSlot`, `getProfile`…)
- [ ] Aucune mention `@everyone`/`@here` ne part (boutons et messages auto avec `allowedMentions: parse: []`)
- [ ] `MemoryItem` : faits onboarding `status: pending` → `ready` après cron 5 min
