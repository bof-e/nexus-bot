const Cooldown = require('../database/models/Cooldown');

class CooldownManager {
  constructor() {
    this._store = new Map();
  }

  isOnCooldown(commandName, userId, cooldownSeconds) {
    const cmd = this._store.get(commandName);
    if (!cmd) return { onCooldown: false };

    const last = cmd.get(userId);
    if (!last) return { onCooldown: false };

    const elapsed = Date.now() - last;
    const cooldownMs = cooldownSeconds * 1000;

    if (elapsed < cooldownMs) {
      return { onCooldown: true, remaining: Math.ceil((cooldownMs - elapsed) / 1000) };
    }
    return { onCooldown: false };
  }

  set(commandName, userId, cooldownSeconds = 86400) {
    if (!this._store.has(commandName)) {
      this._store.set(commandName, new Map());
    }
    const now = Date.now();
    this._store.get(commandName).set(userId, now);

    // Persistance asynchrone sans bloquer le flux de la commande
    const ttlMs = Math.max(cooldownSeconds * 1000, 60_000);
    Cooldown.findOneAndUpdate(
      { key: `cmd:${commandName}:${userId}` },
      { $set: { lastAt: now, expiresAt: new Date(now + ttlMs) } },
      { upsert: true }
    ).catch(() => {});
  }

  /**
   * Réservation atomique et persistante d'un cooldown (ex: /coinflip, /rep).
   * Retourne { ok: true } ou { ok: false, remainingMs }.
   */
  async claimPersistent(key, cooldownMs) {
    const now = Date.now();
    const cutoff = now - cooldownMs;
    const expiresAt = new Date(now + cooldownMs);

    try {
      const updated = await Cooldown.findOneAndUpdate(
        { key, lastAt: { $lte: cutoff } },
        { $set: { lastAt: now, expiresAt } },
        { new: false }
      );
      if (updated) return { ok: true };

      const existing = await Cooldown.findOne({ key }).lean();
      if (existing) {
        const remainingMs = Math.max(0, cooldownMs - (now - existing.lastAt));
        if (remainingMs > 0) return { ok: false, remainingMs };
        // Expiré entre les deux requêtes : retenter la mise à jour
        const retried = await Cooldown.findOneAndUpdate(
          { key, lastAt: { $lte: cutoff } },
          { $set: { lastAt: now, expiresAt } },
          { new: false }
        );
        if (retried) return { ok: true };
        const latest = await Cooldown.findOne({ key }).lean();
        return { ok: false, remainingMs: Math.max(0, cooldownMs - (Date.now() - (latest?.lastAt || now))) };
      }

      try {
        await Cooldown.create({ key, lastAt: now, expiresAt });
        return { ok: true };
      } catch {
        const doc = await Cooldown.findOne({ key }).lean();
        return { ok: false, remainingMs: Math.max(0, cooldownMs - (Date.now() - (doc?.lastAt || now))) };
      }
    } catch {
      // Repli mémoire si Mongo indisponible (ex: tests isolés)
      const mem = this._store.get('_persistent') || new Map();
      this._store.set('_persistent', mem);
      const last = mem.get(key) || 0;
      if (now - last < cooldownMs) return { ok: false, remainingMs: cooldownMs - (now - last) };
      mem.set(key, now);
      return { ok: true };
    }
  }

  /** Restaure les cooldowns de commandes actifs depuis MongoDB au démarrage. */
  async restore() {
    const now = Date.now();
    const rows = await Cooldown.find({ key: /^cmd:/, expiresAt: { $gt: new Date(now) } }).lean().catch(() => []);
    for (const r of rows) {
      const rest = r.key.slice(4);
      const sep = rest.lastIndexOf(':');
      if (sep <= 0) continue;
      const commandName = rest.slice(0, sep);
      const userId = rest.slice(sep + 1);
      if (!this._store.has(commandName)) this._store.set(commandName, new Map());
      this._store.get(commandName).set(userId, r.lastAt);
    }
    return rows.length;
  }

  cleanup(maxAgeMs = 24 * 3600 * 1000) {
    const now = Date.now();
    for (const [cmd, users] of this._store) {
      if (cmd === '_persistent') {
        for (const [k, ts] of users) {
          if (now - ts > maxAgeMs) users.delete(k);
        }
        continue;
      }
      for (const [uid, ts] of users) {
        if (now - ts > maxAgeMs) users.delete(uid);
      }
      if (users.size === 0) this._store.delete(cmd);
    }
  }
}

module.exports = new CooldownManager();
