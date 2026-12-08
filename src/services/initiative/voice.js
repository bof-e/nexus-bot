/**
 * voice.js — la voix du Gouverneur : cartes de registre et gabarits.
 * Le code choisit QUOI dire et QUAND ; ici vivent les variantes de ton.
 * validateText() est le garde-fou : longueur, mentions autorisées, pas d'URL.
 */
const config = require('../../../config');

// Cartes de registre (B5 du plan) — le gouverneur choisit selon la famille.
const REGISTERS = {
  hype:       'On surfe : excitation, énergie, on est en feu.',
  pique:      'Taquinerie : on taquine les situations et les clans, jamais les personnes (sauf rivalité acceptée).',
  fete:       'Célébration : réussite, exploit, anniversaire de communauté.',
  pince:      'Pince-sans-rire : constat sec et drôle.',
  nostalgique:'Référence à un fait passé public (lore), jamais de contenu privé.',
};

const FAMILY_REGISTER = {
  reconnaitre: 'fete',
  reveiller:   'hype',
  surfer:      'hype',
  rassembler:  'pince',
  rivaliser:   'pique',
  saisonnier:  'hype',
  actualite:   'pince',
  memoire:     'nostalgique',
  raconter:    'hype',
};

// Gabarits par type d'occasion. f = facts de l'occasion.
// Retourne { text, title?, color?, named? } — named = ids à mentionner (<@id>).
const TEMPLATES = {
  // ── Reconnaître ──────────────────────────────────────────────
  'level.round': [
    f => ({ text: `Niveau **${f.level}**, ${f.name}. On ne fait pas semblant : c'est du costaud.`, named: [f.userId] }),
    f => ({ text: `Le palier ${f.level} de ${f.name} est atteint. Le grind paie, visiblement.`, named: [f.userId] }),
  ],
  'badge.secret': [
    f => ({ text: `👻 **${f.badge}** pour ${f.name} — le badge que tu ne savais pas chercher. Bien joué.`, named: [f.userId] }),
    f => ({ text: `Personne ne l'a vu venir : **${f.badge}** vient de tomber sur ${f.name}. Secret assumé.`, named: [f.userId] }),
  ],
  'badge.normal': [
    f => ({ text: `Badge **${f.badge}** décroché par ${f.name}. Le collectionneur avance.`, named: [f.userId] }),
  ],
  'raid.victory': [
    f => ({ text: `Le boss est tombé. MVP : **${f.mvp}** (${f.dmg} dégâts). Le reste de la salle peut ranger ses larmes.`, named: f.mvpId ? [f.mvpId] : [] }),
    f => ({ text: `Raid terminé. ${f.mvp} a porté l'équipe sur son dos — ${f.dmg} dégâts, chiffre qui fait taire les critiques.`, named: f.mvpId ? [f.mvpId] : [] }),
  ],
  'territory.captured': [
    f => ({ text: `**[${f.tag}] ${f.clanName}** vient de prendre le territoire aux mains de **[${f.oldTag}]**. Dix minutes pour réagir.`, named: [] }),
  ],
  'streak.long': [
    f => ({ text: `🔥 **${f.days} jours** d'affilée pour ${f.name}. Respect. Sérieusements.`, named: [f.userId] }),
  ],
  // ── Réveiller ────────────────────────────────────────────────
  'silence.quiz': [
    () => ({ text: `Le chat est plus calme qu'un menu Discord. Quiz flash — je lance, vous suivez.`, title: '⚡ Quiz flash' }),
    () => ({ text: `Personne ne dit rien, je suppose que vous réfléchissez. Sauf que non. Quiz flash : go.`, title: '⚡ Quiz flash' }),
  ],
  'silence.lfg': [
    () => ({ text: `Serveur au ralenti, joueurs en vocal. Si vous jouez à quelque chose ce soir, l'annonce LFG existe pour ça.`, title: '📣 LFG' }),
  ],
  'silence.callout': [
    () => ({ text: `Toujours là ? Le serveur ne mord pas. Venez dire un mot.`, title: '👋 Relance' }),
  ],
  // ── Surfer ───────────────────────────────────────────────────
  'hot.raid': [
    f => ({ text: `${f.authors} personnes parlent en même temps. J'ai réveillé quelque chose dans la cave.`, title: '🔥 Ça chauffe' }),
    f => ({ text: `Le chat est en feu (${f.ratio}× la normale). Moment parfait pour réveiller le boss.`, title: '🔥 Ça chauffe' }),
  ],
  'hot.xp_rush': [
    f => ({ text: `L'ambiance est au top. Je double l'XP — XP Rush activé pendant 30 minutes.`, title: '🔥 XP Rush' }),
  ],
  'hot.say': [
    f => ({ text: `En ce moment, ${f.authors} d'entre vous sont en train de parler. Moi je surveille.`, title: '👀 Pouls' }),
  ],
  // ── Rassembler ───────────────────────────────────────────────
  'gamers.lfg': [
    f => ({ text: `${f.n} joueurs sur **${f.game}** en même temps et pas de LFG ouvert. L'un de vous lance l'annonce ou je continue de vous regarder.`, title: '🎮 Convergence', named: (f.users || []).slice(0, 3) }),
  ],
  'lfg.orphan': [
    f => ({ text: `Le LFG **${f.game}** expire bientôt avec ${f.participants} participant${f.participants > 1 ? 's' : ''}. Il reste des places — quelqu'un ?`, title: '📣 LFG qui s\'éteint' }),
  ],
  'gamers.callout': [
    f => ({ text: `${f.n} joueurs lancent **${f.game}**. Et toujours pas de LFG. À un moment il faut aider le hasard.`, title: '🎮 Convergence' }),
  ],
  // ── Rivaliser ────────────────────────────────────────────────
  'clan.lag': [
    f => ({ text: `[${f.leaderTag}] vous a pris **${f.gap} XP** d'avance cette semaine. [${f.tag}] ${f.clanName}, c'est un clan ou un club de lecture ?`, title: '⚔️ Course de clans' }),
    f => ({ text: `La course clan fait mal : [${f.tag}] est à ${f.pct}% de l'XP de [${f.leaderTag}]. Ralliement général ?`, title: '⚔️ Course de clans' }),
  ],
  'duel.rematch': [
    f => ({ text: `${f.a} vs ${f.b} : ${f.score} en ${f.n} duels cette semaine. La belle n'attend pas.`, title: '🥊 La belle', named: [f.aId, f.bId].filter(Boolean).slice(0, 2) }),
  ],
  'territory.war': [
    f => ({ text: `[${f.tagA}] et [${f.tagB}] sont à **${f.gap} XP** l'un de l'autre aujourd'hui. La guerre de territoire sent le récap.`, title: '⚔️ Guerre de clans' }),
  ],
  // ── Saisonnier ───────────────────────────────────────────────
  'season.homestretch': [
    f => ({ text: `Plus que **${f.hours} h** de saison et **${f.gap} XP** séparent le podium. Chaque message compte maintenant.`, title: '🏆 Dernière ligne droite' }),
  ],
  // ── Arc narratif (phase 5) ────────────────────────────────────
  'story.intro': [
    f => ({ text: `Chapitre 1/${f.total} — **${f.name}**, ${f.epithet || 'une entité qui rôde'}, a posé ses valises à ${f.guildName}. ${f.total} jours. On verra qui des deux restants en tête.`, title: '📖 Le chapitre s\'ouvre' }),
    f => ({ text: `On commence une nouvelle épopée : **${f.name}** (${f.epithet || 'inclassable'}) menace ${f.guildName}. ${f.total} chapitres, un par jour. Le serveur a été prévenu.`, title: '📖 Prologue' }),
  ],
  'story.beat': [
    f => ({ text: `Chapitre ${f.day}/${f.total} : **${f.name}** est de retour, plus fort qu'hier. Les statistiques de dégâts montent, l'ambiance descend.`, title: '📖 Chapitre en cours' }),
    f => ({ text: `Il est ${f.day}h du matin et **${f.name}** rôde encore. Chapitre ${f.day}/${f.total}. La prochaine étape approche — ou pas.`, title: '📖 Chapitre en cours' }),
  ],
  'story.finale': [
    f => ({ text: `Dernier chapitre : **${f.name}** tombe… ou fait semblant. Le serveur a tenu ${f.total} jours. Verdict au prochain récap — et au classement.`, title: '📖 Épilogue' }),
    f => ({ text: `Fin de l'arc : ${f.name} quitte la scène après ${f.total} chapitres. ${f.guildName} respire. Ou croit respirer.`, title: '📖 Épilogue' }),
  ],
  // ── Actualité ────────────────────────────────────────────────
  'patch.quiz': [
    f => ({ text: `Le patch **${f.game}** est tombé il y a ${f.hours} h et des joueurs y sont déjà. Quiz éclair sur les nouveautés — go.`, title: '📰 Patch note' }),
  ],
  // ── Mémoire (phase 4) ────────────────────────────────────────
  'lore.recall': [
    f => ({ text: f.text || `On se souvient : ${f.fact}. Comme mardi, comme toujours.`, named: [] }),
  ],
  // ── Retour ───────────────────────────────────────────────────
  'comeback.say': [
    f => ({ text: `Bon retour ${f.name} — tu étais parti ${f.days} jours. Le serveur a changé, ou peut-être pas. Venez voir.`, named: [f.userId] }),
    f => ({ text: `${f.name} revient après ${f.days} jours d'absence. Nexus garde les comptes, figure-toi.`, named: [f.userId] }),
  ],
};

/** Anti-répétition : distance de Jaccard entre deux textes. */
function similarity(a, b) {
  const A = new Set(a.toLowerCase().split(/\W+/).filter(w => w.length > 3));
  const B = new Set(b.toLowerCase().split(/\W+/).filter(w => w.length > 3));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * Garde-fou texte (B6) : ≤ 400 car., aucune mention hors <@id> fournis,
 * pas de @here/@everyone, pas d'URL, pas d'injection de salon/rôle.
 * @returns {boolean}
 */
function validateText(text, allowedUserIds = []) {
  if (!text || typeof text !== 'string') return false;
  if (text.length > 400) return false;
  // Chaque mention utilisateur doit figurer dans la liste autorisée
  const mentions = [...text.matchAll(/<@(\d+)>/g)].map(m => m[1]);
  if (mentions.some(id => !allowedUserIds.includes(id))) return false;
  if (text.includes('@here') || text.includes('@everyone')) return false;
  if (/<@&\d+>|<#\d+>|<@!|https?:\/\/|www\./i.test(text)) return false;
  if (/```/.test(text)) return false;
  return true;
}

/**
 * Rend un gabarit pour une occasion. `recentTexts` = textes des dernières
 * initiatives (anti-répétition, similarité < 0,8 exigée).
 * @returns {{ text, title?, color?, named: string[] } | null}
 */
function render(type, facts, recentTexts = [], rng = Math.random) {
  const variants = TEMPLATES[type];
  if (!variants?.length) return null;
  // Mélange les variantes pour éviter l'ordre fixe
  const order = variants.map((_, i) => i).sort(() => rng() - 0.5);
  for (const i of order) {
    let out;
    try { out = variants[i](facts || {}); } catch { continue; }
    if (!out?.text) continue;
    const named = (out.named || []).filter(Boolean);
    const text = named.reduce((t, id) => t.replace(`{u:${id}}`, `<@${id}>`), out.text);
    const withMentions = named.map(id => `<@${id}>`).join(' ');
    const full = withMentions && !text.includes('<@') ? `${withMentions} — ${text}` : text;
    if (!validateText(full, named)) continue;
    if (recentTexts.some(t => similarity(full, t) > 0.8)) continue;
    return { text: full, title: out.title || null, color: out.color || null, named };
  }
  return null;
}

/** Salons autorisés : Setting 'initiative_channels' (CSV) sinon config.channels.gaming. */
async function allowedChannels() {
  const { default: UserRepository } = { default: require('../../database/UserRepository') };
  const raw = await UserRepository.getSetting('initiative_channels');
  if (raw) return raw.split(',').map(s => s.trim()).filter(Boolean);
  return config.channels.gaming ? [config.channels.gaming] : [];
}

module.exports = { REGISTERS, FAMILY_REGISTER, TEMPLATES, render, validateText, similarity, allowedChannels };
