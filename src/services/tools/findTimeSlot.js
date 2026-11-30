const { PermissionFlagsBits } = require('discord.js');
const MemoryService = require('../MemoryService');
const VoiceSession  = require('../../database/models/VoiceSession');

const TZ = 'Africa/Porto-Novo';

function hourInCotonou(ts) {
  return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: 'numeric', hour12: false }).format(new Date(ts))) % 24;
}
function dayInCotonou(ts) {
  return new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'short' }).format(new Date(ts));
}

module.exports = {
  name: 'findTimeSlot',
  description: 'Trouve 3 créneaux de jeu probables pour un jeu donné (croise horaires des membres et pics vocaux). Lecture seule.',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      jeu: { type: 'string', description: 'Le jeu concerné (ex: Valorant)' },
      joueur_ids: { type: 'array', items: { type: 'string' }, description: 'IDs Discord des joueurs à croiser (vide = tout le serveur)' },
    },
    required: ['jeu'],
  },
  async execute(args, ctx) {
    const Features = require('../ai/Features');
    if (!(await Features.isEnabled('planificateur'))) {
      return { error: 'le planificateur de sessions n\'est pas activé (/config ia planificateur true)' };
    }
    const jeu = String(args.jeu || '').slice(0, 60);

    // 1. Pics vocaux des 14 derniers jours (heure de Cotonou)
    const since = Date.now() - 14 * 86400_000;
    const sessions = await VoiceSession.find({ guildId: ctx.guild.id, leftAt: { $gte: since } })
      .select('joinedAt discordId durationSec').lean().catch(() => []);
    const byHour = new Map();
    for (const s of sessions) {
      if (s.durationSec < 300) continue;
      const h = hourInCotonou(s.joinedAt);
      byHour.set(h, (byHour.get(h) || 0) + s.durationSec);
    }
    const peaks = [...byHour.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => h);

    // 2. Faits « horaire » des membres qui jouent à ce jeu
    const facts = await MemoryService.searchAllUserFacts({ guildId: ctx.guild.id, query: `horaire ${jeu}`, requesterId: ctx.discordId }).catch(() => []);
    const slots = new Set();
    for (const f of facts) {
      const t = String(f.text || '').toLowerCase();
      if (t.includes('soir')) slots.add('soir');
      if (t.includes('après-midi') || t.includes('aprem')) slots.add('aprem');
      if (t.includes('week-end') || t.includes('weekend')) slots.add('weekend');
      if (t.includes('matin') || t.includes('tôt')) slots.add('matin');
    }

    // 3. Proposition de 3 créneaux concrets (prochains jours, picsvocaux sinon 20h-22h)
    const proposals = [];
    const hours = peaks.length ? peaks : [20, 21, 22];
    const dayNames = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
    const now = new Date();
    const cotNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }).format(now)) % 24;

    for (let i = 0; i < 3; i++) {
      const d = new Date(now.getTime() + (i + 1) * 86400_000 + (i === 2 ? 3 * 86400_000 : 0)); // J+1, J+2, J+5
      const h = hours[i % hours.length];
      const hh = String(h).padStart(2, '0') + 'h00';
      const dayLabel = dayNames[Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d) === 'Sun' ? 0 :
        ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d)])] || '?';
      proposals.push(`${dayLabel} à ${hh} (heure de Cotonou)`);
    }

    const factLine = slots.size ? `Créneaux déclarés par les joueurs : ${[...slots].join(', ')}.` : 'Aucun horaire déclaré en mémoire pour ce jeu.';
    return `Pour **${jeu}**, les pics vocaux du serveur sont vers **${peaks.map(h => String(h).padStart(2,'0')+'h').join(', ') || '20h-22h'}**. ${factLine}\n\n3 créneaux proposés :\n${proposals.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nTu peux lancer un sondage avec ces options via createPoll, ou me demander de créer l'événement directement.`;
  },
};
