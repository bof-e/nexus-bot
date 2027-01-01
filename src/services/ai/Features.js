const UserRepository = require('../../database/UserRepository');

// Chaque fonction ambiante est désactivée par défaut : actif seulement si '1'.
const FEATURES = {
  vision:          'Vision (analyse d\'images jointes à Nexus)',
  mod_lien:        'Modération assistée des liens',
  evenements_ia:   'Événements générés par IA (quiz patch notes…)',
  recap_hebdo:     'Récap hebdomadaire narré',
  rapport_mensuel: 'Rapport mensuel de santé (staff)',
  matchmaking_lfg: 'Suggestions de coéquipiers dans les LFG',
  vocal_proactif:  'Annonce vocale proactive (clans en vocal)',
  accueil_ia:      'Accueil IA des nouveaux membres (DM + rôles + suggestions)',
  rattrapage:      'Commande /rattrapage (résumé de ce qui a été raté)',
  planificateur:   'Planificateur de sessions (outil findTimeSlot)',
  rivalites:       'Rivalités automatiques (/rivalite)',
  tickets_ia:      'Tickets assistés par la base de connaissance',
  carte_joueur:    'Commande /carte (carte de joueur)',
  hall_of_fame:    'Hall of fame (messages cultes + lore)',
  tournois:        'Tournois auto-organisés (/tournoi)',
  campagne_clans:  'Campagne de clans hebdomadaire',
  initiatives:     'Gouverneur d\'initiatives (mode ombre/live)',
  rss_ia:          'Résumés IA des actualités RSS (/rss)',
};

const key = (name) => `ai_feature_${name}`;

async function isEnabled(name) {
  return (await UserRepository.getSetting(key(name))) === '1';
}

async function set(name, value) {
  await UserRepository.setSetting(key(name), value ? '1' : '0');
}

async function status() {
  const out = {};
  for (const name of Object.keys(FEATURES)) {
    out[name] = await isEnabled(name);
  }
  return out;
}

module.exports = { FEATURES, isEnabled, set, status };
