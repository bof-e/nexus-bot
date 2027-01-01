const fs = require('fs');
const path = require('path');
const { PermissionFlagsBits } = require('discord.js');
const logger = require('../../utils/logger');

const TOOLS_DIR = path.join(__dirname, '..', 'tools');
const DEFAULT_TIMEOUT_MS = 8000;
const tools = new Map(); // name -> tool
const stats = { calls: 0, errors: 0, timeouts: 0 };

// Chargement automatique des fichiers src/services/tools/*.js
// (même principe que CommandLoader pour les commandes)
function load() {
  if (!fs.existsSync(TOOLS_DIR)) return;
  for (const file of fs.readdirSync(TOOLS_DIR)) {
    if (!file.endsWith('.js')) continue;
    try {
      const tool = require(path.join(TOOLS_DIR, file));
      if (tool?.name && tool.execute) {
        tools.set(tool.name, tool);
      } else {
        logger.warn(`[ToolRegistry] ${file} ignoré (name/execute manquant)`);
      }
    } catch (e) {
      logger.error(`[ToolRegistry] Erreur chargement ${file} : ${e.message}`);
    }
  }
  logger.info(`[ToolRegistry] ${tools.size} outil(s) chargé(s)`);
}
load();

/** Outils qu'un membre peut voir, convertis au format OpenAI function. */
function listFor(member) {
  const out = [];
  for (const t of tools.values()) {
    const perms = t.requiredPermissions || [];
    const ok = !perms.length || perms.every(p => member?.permissions?.has(PermissionFlagsBits[p]));
    if (ok) {
      out.push({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      });
    }
  }
  return out;
}

/** Tous les outils déclarés (pour /ai ou debug). */
function listAll() {
  return [...tools.values()];
}

function get(name) {
  return tools.get(name);
}

function getStats() {
  return { ...stats };
}

/**
 * Exécute un outil en revérifiant les permissions sur le demandeur,
 * avec un timeout dur (8s par défaut) pour ne jamais bloquer la boucle agent.
 * Ne lance jamais d'exception : renvoie { error } en cas de problème.
 */
async function run(name, args, ctx, timeoutMs = DEFAULT_TIMEOUT_MS) {
  stats.calls++;
  const tool = tools.get(name);
  if (!tool) {
    stats.errors++;
    return { error: `outil inconnu : ${name}` };
  }

  const perms = tool.requiredPermissions || [];
  if (perms.length && !perms.every(p => ctx.member?.permissions?.has(PermissionFlagsBits[p]))) {
    stats.errors++;
    return { error: 'permissions insuffisantes' };
  }

  let timer = null;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => tool.execute(args || {}, ctx)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Délai outil dépassé (${Math.round(timeoutMs / 1000)}s)`);
          err.isTimeout = true;
          reject(err);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    return result ?? { ok: true };
  } catch (e) {
    stats.errors++;
    if (e.isTimeout) stats.timeouts++;
    logger.warn(`[ToolRegistry] ${name} : ${e.message}`);
    return { error: e.message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { listFor, listAll, get, getStats, run, tools };
