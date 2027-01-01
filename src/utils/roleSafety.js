const { PermissionFlagsBits } = require('discord.js');

const FORBIDDEN_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.MentionEveryone,
];

/**
 * Vérifie qu'un rôle peut être attribué en toute sécurité par un bouton
 * (non géré par une intégration, sans permission sensible, et sous la hiérarchie du bot/acteur).
 */
function isSafeAssignableRole(role, guild, actorMember = null) {
  if (!role || !guild) return { ok: false, reason: 'Rôle ou serveur introuvable.' };
  if (role.id === guild.id) return { ok: false, reason: 'Le rôle @everyone ne peut pas être attribué.' };
  if (role.managed) return { ok: false, reason: `Le rôle **${role.name}** est géré par une intégration.` };

  const hasForbidden = FORBIDDEN_PERMISSIONS.some(perm => role.permissions?.has(perm));
  if (hasForbidden) {
    return { ok: false, reason: `Le rôle **${role.name}** possède des permissions sensibles et ne peut pas être attribué par bouton.` };
  }

  const botHighest = guild.members?.me?.roles?.highest;
  if (botHighest && role.position >= botHighest.position) {
    return { ok: false, reason: `Le rôle **${role.name}** est au-dessus ou au même niveau que mon rôle le plus haut.` };
  }

  if (actorMember && guild.ownerId !== actorMember.id) {
    const actorHighest = actorMember.roles?.highest;
    if (actorHighest && role.position >= actorHighest.position) {
      return { ok: false, reason: `Le rôle **${role.name}** est au-dessus ou au même niveau que ton rôle le plus haut.` };
    }
  }

  return { ok: true };
}

module.exports = { FORBIDDEN_PERMISSIONS, isSafeAssignableRole };
