/**
 * InitiativeGovernor — l'arbitre unique des initiatives (plan d'évolution, phases 2-4).
 *
 * Détecteurs purs → occasions notées → seuil θ → réservation (index unique
 * sur dedupeKey) → planification 1-12 min → revalidation → exécution.
 * Le silence est le comportement par défaut : tout est journalisé, y compris
 * les refus. Mode : off (défaut) / shadow (journal seulement) / live.
 */
const fs = require('fs');
const path = require('path');
const config = require('../../../config');
const logger = require('../../utils/logger');
const UserRepository = require('../../database/UserRepository');
const InitiativeRepository = require('../../database/InitiativeRepository');
const InitiativeLog = require('../../database/models/InitiativeLog');
const User = require('../../database/models/User');
const NexusBus = require('../NexusBus');
const PulseService = require('../PulseService');
const Features = require('../ai/Features');
const UsageTracker = require('../ai/UsageTracker');
const LLMService = require('../ai/LLMService');
const LogService = require('../LogService');
const voice = require('./voice');

const TICK_MS = 2 * 60_000;
const DEBOUNCE_MS = 20_000;
const MAX_DETECTOR_FAILURES = 5;
const WAKE_EVENTS = new Set(['voice.joined', 'voice.left', 'duel.finished', 'territory.captured', 'giveaway.ended', 'patch.indexed', 'season.ended']);

// ── Chargement auto des détecteurs et actions (convention ToolRegistry) ──
function loadDir(dir) {
  const out = new Map();
  const abs = path.join(__dirname, dir);
  if (!fs.existsSync(abs)) return out;
  for (const f of fs.readdirSync(abs).filter(f => f.endsWith('.js') && !f.startsWith('_'))) {
    try {
      const mod = require(path.join(abs, f));
      if (mod?.id) out.set(mod.id, mod);
    } catch (e) {
      logger.error(`[Governor] chargement ${dir}/${f} : ${e.message}`);
    }
  }
  return out;
}

class InitiativeGovernor {
  constructor() {
    this.client = null;
    this.detectors = loadDir('detectors');
    this.actions = loadDir('actions');
    this.startedAt = 0;
    this.running = false;
    this.tickTimer = null;
    this.lastTickAt = 0;
    this.detectorFailures = new Map(); // id → échecs consécutifs
    this.disabledDetectors = new Set();
    // État mémoire : qui a été vu quand (comebacks) + files d'attente
    this.seenAt = new Map();   // discordId → ts
    this.comebacks = [];      // { userId, at, gapDays }
    this._modeCache = { at: 0, value: 'off' };
    this._detectorsCache = { at: 0, value: null }; // null = tous autorisés
    this._lastSkipLog = new Map(); // dedupeKey → ts (anti-spam des logs "skipped")
  }

  /** Une entrée "skipped" par occasion et par 30 min max — sinon le journal
   *  se remplit de doublons quand une occasion est durablement sous le seuil. */
  _shouldLogSkip(dedupeKey) {
    const now = Date.now();
    const last = this._lastSkipLog.get(dedupeKey) || 0;
    if (now - last < 30 * 60_000) return false;
    this._lastSkipLog.set(dedupeKey, now);
    if (this._lastSkipLog.size > 500) {
      for (const [k, t] of this._lastSkipLog) if (now - t > 3600_000) this._lastSkipLog.delete(k);
    }
    return true;
  }

  /** Détecteurs autorisés par /config ia (Setting initiative_detectors, CSV). */
  async allowedDetectors() {
    if (Date.now() - this._detectorsCache.at < 60_000) return this._detectorsCache.value;
    const raw = await UserRepository.getSetting('initiative_detectors').catch(() => '');
    const set = raw ? new Set(raw.split(',').map(s => s.trim()).filter(Boolean)) : null;
    this._detectorsCache = { at: Date.now(), value: set };
    return set;
  }

  init(client) {
    if (this.client) return;
    this.client = client;
    this.startedAt = Date.now();

    // Faits du bus : suivi des présences pour les comebacks + anti-rebond
    NexusBus.on('any', (evt) => {
      this.noteActors(evt);
      if (WAKE_EVENTS.has(evt.type)) this.scheduleTick();
    });

    // Amorçage seenAt depuis lastMessageXP (borné)
    User.find({ lastMessageXP: { $gt: 0 } }).sort({ lastMessageXP: -1 }).limit(500)
      .select('discordId lastMessageXP').lean()
      .then(users => {
        for (const u of users) if (!this.seenAt.has(u.discordId)) this.seenAt.set(u.discordId, u.lastMessageXP);
      }).catch(() => {});

    // Les 'scheduled' orphelins d'un redémarrage sont annulés proprement
    InitiativeLog.updateMany({ status: 'scheduled' }, { $set: { status: 'skipped', silenceReason: 'redémarrage' } })
      .catch(() => {});

    logger.info(`[Governor] ${this.detectors.size} détecteurs, ${this.actions.size} actions chargés`);
  }

  /** Anti-rebond : un passage au plus toutes les 20 s même si le bus publie fort. */
  scheduleTick() {
    if (this.tickTimer) return;
    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      this.tick(this.client).catch(e => logger.warn(`[Governor] tick : ${e.message}`));
    }, DEBOUNCE_MS);
    if (this.tickTimer.unref) this.tickTimer.unref();
  }

  /** Vu / revu : détecte les retours après > 7 jours. */
  noteActors(evt) {
    const now = Date.now();
    for (const uid of evt.actors || []) {
      const prev = this.seenAt.get(uid);
      if (prev && now - prev > 7 * 86400_000 && now - prev < 30 * 86400_000) {
        this.comebacks.push({ userId: uid, at: now, gapDays: (now - prev) / 86400_000 });
        if (this.comebacks.length > 10) this.comebacks.shift();
      }
      this.seenAt.set(uid, now);
    }
  }

  // ── Gardes ────────────────────────────────────────────────────────────
  async mode() {
    if (Date.now() - this._modeCache.at < 30_000) return this._modeCache.value;
    const raw = await UserRepository.getSetting('initiative_mode').catch(() => null);
    const v = ['off', 'shadow', 'live'].includes(raw) ? raw : 'off';
    this._modeCache = { at: Date.now(), value: v };
    return v;
  }

  quietNow() {
    const { quietStartHour, quietEndHour } = config.initiative;
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: config.initiative.timezone, hour: 'numeric', hour12: false }).formatToParts(new Date());
    const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10) % 24;
    return quietStartHour > quietEndHour
      ? (hour >= quietStartHour || hour < quietEndHour)
      : (hour >= quietStartHour && hour < quietEndHour);
  }

  async guardCheck(guildId, { forSend = false } = {}) {
    const mode = await this.mode();
    if (mode === 'off') return { ok: false, reason: 'mode off' };
    if (!(await Features.isEnabled('initiatives'))) return { ok: false, reason: 'feature initiatives désactivée' };
    if (Date.now() - this.startedAt < config.initiative.bootGraceMin * 60_000) return { ok: false, reason: 'délai de grâce démarrage' };
    if (this.quietNow()) return { ok: false, reason: 'heures calmes (23h-8h Cotonou)' };
    if (forSend) {
      const last = await InitiativeRepository.lastSentAt(guildId);
      if (last && Date.now() - last < config.initiative.minGapMin * 60_000) return { ok: false, reason: `écart min ${config.initiative.minGapMin} min` };
    }
    return { ok: true, mode };
  }

  /** Plafonds journalier/horaires et budget de trésorerie. */
  async capsOk(guildId, action) {
    const [today, hour, treasury] = await Promise.all([
      InitiativeRepository.sentToday(guildId),
      InitiativeRepository.sentLastHour(guildId),
      InitiativeRepository.treasuryToday(guildId),
    ]);
    if (today >= config.initiative.maxPerDay) return { ok: false, reason: `plafond ${config.initiative.maxPerDay}/jour atteint` };
    if (hour >= config.initiative.maxPerHour) return { ok: false, reason: `plafond ${config.initiative.maxPerHour}/heure atteint` };
    const cost = action?.cost || {};
    if ((cost.coins || 0) > 0 && treasury.coins + cost.coins > config.initiative.treasuryCoinsPerDay)
      return { ok: false, reason: 'trésorerie coins épuisée' };
    if ((cost.xp || 0) > 0 && treasury.xp + cost.xp > config.initiative.treasuryXpPerDay)
      return { ok: false, reason: 'trésorerie XP épuisée' };
    return { ok: true };
  }

  // ── Score ─────────────────────────────────────────────────────────────
  async scoreOccasion(occasion, guildId, ctx) {
    const weight = await InitiativeRepository.weightOf(occasion.type, occasion.targets?.channelId).catch(() => 1);
    const recentSame = ctx.recentSent.filter(l => l.type === occasion.type).length;
    const novelty = 1 / (1 + recentSame);
    // Bruit léger : imprévisibilité sans jamais franchir le plafond
    const noise = 0.97 + Math.random() * 0.06;
    const score = weight * occasion.relevance * novelty * occasion.timingFit * noise;
    return {
      score: Math.round(score * 1000) / 1000,
      parts: { weight, relevance: occasion.relevance, novelty: Math.round(novelty * 100) / 100, timingFit: occasion.timingFit, noise: Math.round(noise * 100) / 100 },
    };
  }

  /** Seuil : θ de base + fatigue (2 issues ignorées de suite) + léger bruit. */
  async theta(guildId) {
    const outcomes = await InitiativeRepository.recentOutcomes(guildId, 2).catch(() => []);
    const fatigued = outcomes.length === 2 && outcomes.every(s => s < 0.2);
    return config.initiative.thetaDefault + (fatigued ? 0.10 : 0) + (Math.random() - 0.5) * 0.04;
  }

  // ── Texte : gabarit d'abord, IA seulement si score élevé ──────────────
  async renderText(occasion, actionId, params, namedUsers, score) {
    const occasionType = params.occasionType || occasion.type;
    const facts = { ...(occasion.facts || {}), register: voice.FAMILY_REGISTER[occasion.family] || 'pince' };

    // Noms des membres cités pour les gabarits (bornés aux autorisés)
    if (namedUsers?.length) {
      const users = await User.find({ discordId: { $in: namedUsers } }).select('discordId username').lean();
      const byId = Object.fromEntries(users.map(u => [u.discordId, u.username]));
      facts.name = facts.name || byId[namedUsers[0]] || 'un membre';
      facts.userId = facts.userId || namedUsers[0];
      facts.users = namedUsers; // les gabarits ne nomment que les autorisés
    }

    const recentTexts = await InitiativeRepository.recentSentTexts(occasion.guildId || '', 2).catch(() => []);
    const tpl = voice.render(occasionType, facts, recentTexts);
    if (tpl) return { ...tpl, usedLlm: false };

    // Repli : gabarit du type d'occasion lui-même
    const tpl2 = voice.render(occasion.type, facts, recentTexts);
    if (tpl2) return { ...tpl2, usedLlm: false };
    return null;
  }

  /** Rédaction IA (score > 0.75, budget OK, part initiatives < llmShare). */
  async draftLLM(occasion, actionId, namedUsers, score, facts) {
    try {
      if (score < 0.75) return null;
      if (await UsageTracker.isOverBudget()) return null;
      if ((await UsageTracker.initiativeShare().catch(() => 1)) > config.initiative.llmShare) return null;

      const register = voice.REGISTERS[voice.FAMILY_REGISTER[occasion.family]] || voice.REGISTERS.pince;
      const lastTexts = await InitiativeRepository.recentSentTexts(occasion.guildId || '', 2).catch(() => []);
      const system = `Tu es Nexus, le bot d'une communauté gaming. ${register}\n` +
        `Écris UNE phrase courte (max 200 caractères), en français, ton rival gaming sarcastique mais fair-play. ` +
        `Jamais de @here, @everyone, rôle, URL ou mention hors de celles fournies. Pas de contenu privé.`;
      const prompt = `Faits (JSON) : ${JSON.stringify(facts).slice(0, 800)}\n` +
        (lastTexts.length ? `Ne répète pas ces formulations : ${lastTexts.map(t => `"${t}"`).join(' / ')}\n` : '') +
        `Mentions autorisées : ${namedUsers.map(id => `<@${id}>`).join(' ') || 'aucune'}`;
      const text = await LLMService.generateOnce({ system, prompt, tier: 'smart', purpose: 'initiative' });
      if (!text) return null;
      const clean = text.replace(/@everyone|@here/gi, '').trim();
      if (!voice.validateText(clean, namedUsers)) return null;
      return { text: clean, title: null, named: namedUsers, usedLlm: true };
    } catch { return null; }
  }

  // ── Boucle principale ─────────────────────────────────────────────────
  async tick(client) {
    client = client || this.client;
    if (!client || this.running) return;
    this.running = true;
    try {
      await this.processScheduled(client);
      await this.measureOutcomes(client);
      await this.decide(client);
    } catch (e) {
      logger.warn(`[Governor] tick erreur : ${e.message}`);
    } finally {
      this.running = false;
      this.lastTickAt = Date.now();
    }
  }

  /** Exécute les initiatives planifiées arrivées à échéance. */
  async processScheduled(client) {
    const due = await InitiativeRepository.dueScheduled();
    for (const doc of due) {
      try {
        await this.executePlanned(doc, client);
      } catch (e) {
        logger.warn(`[Governor] exécution ${doc._id} : ${e.message}`);
        await InitiativeRepository.markStatus(doc._id, 'failed', { silenceReason: e.message }).catch(() => {});
      }
    }
  }

  async executePlanned(doc, client) {
    const guild = await client.guilds.fetch(doc.guildId).catch(() => null)
      || client.guilds.cache.get(doc.guildId)
      || client.guilds.cache.first();
    if (!guild) return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'guilde introuvable' });

    // Revalidation : la situation a pu changer pendant le délai
    const guard = await this.guardCheck(guild.id, { forSend: true });
    if (!guard.ok) {
      const mode = await this.mode();
      if (mode === 'shadow') {
        return this.shadowLog(doc, `repoussée : ${guard.reason}`);
      }
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: guard.reason });
    }

    const occasion = doc.facts?._occasion;
    if (!occasion || occasion.expiresAt < Date.now()) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'occasion expirée' });
    }

    // Salon : whitelist + @everyone-visible
    const channelId = await this.pickChannel(guild, occasion);
    if (!channelId) return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'aucun salon autorisé' });

    const action = this.actions.get(doc.action) || this.actions.get('say');
    if (!action) return InitiativeRepository.markStatus(doc._id, 'failed', { silenceReason: 'action inconnue' });

    // Ciblage nominatif : opt-out + plafonds
    const rawNamed = occasion.targets?.users || [];
    const filtered = await InitiativeRepository.filterTargets(rawNamed, {
      excludeVoiceOptOut: !!occasion.targets?.fromVoice,
    });
    if (rawNamed.length && !filtered.length) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'cible en opt-out' });
    }
    const named = await InitiativeRepository.allowedNamed(filtered, guild.id);
    if (rawNamed.length && !named.length) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'plafond nominatif atteint' });
    }

    // Rédaction : gabarit, IA si score élevé, sinon rien
    const score = doc.score || 0;
    const actionParams = doc.facts?._actionParams || {};
    let content = await this.renderText(occasion, doc.action, actionParams, named, score);
    if (!content) content = await this.draftLLM(occasion, doc.action, named, score, occasion.facts || {});
    if (!content) {
      // Dernier recours : gabarit du type d'occasion sans nom
      content = voice.render(occasion.type, occasion.facts || {}, [], Math.random);
      if (content) content.named = [];
    }
    if (!content) return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'rédaction impossible' });

    // Garde-fou final : les mentions du texte final doivent être exactement `named`
    if (!voice.validateText(content.text, named)) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'mentions non autorisées' });
    }

    // Référence de lore dans ~1 initiative sur 3 (phase 4) — vérifiée avant envoi
    if (Math.random() < 0.33) {
      const lore = await require('../LoreService').recall(guild.id, occasion).catch(() => null);
      if (lore) {
        const withLore = `${content.text}\n*${lore}*`;
        if (voice.validateText(withLore, named)) content.text = withLore;
      }
    }

    const params = {
      ...actionParams, // eventId, game, clanId, reward… selon l'action
      text: content.text, title: content.title || null,
      channelId, namedUsers: named,
      facts: { ...(occasion.facts || {}), register: voice.FAMILY_REGISTER[occasion.family] || 'pince' },
    };
    if (!action.validate(params)) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: 'validation params' });
    }

    const effCost = typeof action.effectiveCost === 'function' ? action.effectiveCost(params) : action.cost;
    const caps = await this.capsOk(guild.id, { cost: effCost });
    if (!caps.ok) return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: caps.reason });

    if (guard.mode === 'shadow') {
      return this.shadowLog(doc, `aurait dit : "${params.text?.slice(0, 120) || action.id}" dans <#${channelId}> (${doc.type}, score ${score})`);
    }

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    let usedAction = action;
    let usedParams = params;
    let usedContent = content;
    let result = await action.execute(params, { client, guild, channel, occasion });

    // Si l'action choisie (ex: launchEvent) est indisponible au moment d'exécuter,
    // tenter les candidats suivants compatibles dans la trésorerie.
    if (result?.skipped && Array.isArray(occasion.candidateActions)) {
      for (const cand of occasion.candidateActions) {
        const altAction = this.actions.get(cand.action);
        if (!altAction || (altAction.id === action.id && JSON.stringify(cand.params || {}) === JSON.stringify(actionParams))) continue;
        const altParams = cand.params || {};
        const altContent = await this.renderText(occasion, altAction.id, altParams, named, score) || usedContent;
        if (!altContent || !voice.validateText(altContent.text, named)) continue;
        const merged = {
          ...altParams,
          text: altContent.text, title: altContent.title || null,
          channelId, namedUsers: named,
          facts: { ...(occasion.facts || {}), register: voice.FAMILY_REGISTER[occasion.family] || 'pince' },
        };
        if (!altAction.validate(merged)) continue;
        const altCost = typeof altAction.effectiveCost === 'function' ? altAction.effectiveCost(merged) : altAction.cost;
        const altCaps = await this.capsOk(guild.id, { cost: altCost });
        if (!altCaps.ok) continue;
        const altResult = await altAction.execute(merged, { client, guild, channel, occasion });
        if (!altResult?.skipped) {
          usedAction = altAction;
          usedParams = merged;
          usedContent = altContent;
          result = altResult;
          break;
        }
      }
    }

    if (result?.skipped) {
      return InitiativeRepository.markStatus(doc._id, 'skipped', { silenceReason: result.reason || 'action indisponible' });
    }
    const finalCost = typeof usedAction.effectiveCost === 'function' ? usedAction.effectiveCost(usedParams) : usedAction.cost;
    const treasury = result?.treasury || { coins: finalCost?.coins || 0, xp: finalCost?.xp || 0 };
    await InitiativeRepository.markStatus(doc._id, 'sent', {
      action: usedAction.id,
      messageId: result.message?.id || null,
      channelId: result.channelId || channelId,
      sentAt: Date.now(),
      namedUsers: named,
      treasury,
      llm: { used: !!usedContent.usedLlm },
      'facts._text': usedParams.text || '',
    });

    // Transparence : une ligne dans le salon de logs
    LogService.log(guild, 'Initiative',
      `${doc.type} → #${channelId} (score ${score})`,
      `"${(usedParams.text || '').slice(0, 200)}"${usedContent.usedLlm ? ' [IA]' : ' [gabarit]'}`,
      0x5865F2).catch(() => {});
  }

  /** Salon cible : celui de l'occasion s'il est whitelisté, sinon le 1er autorisé. */
  async pickChannel(guild, occasion) {
    const allowed = await voice.allowedChannels();
    const wanted = occasion.targets?.channelId;
    if (wanted && allowed.includes(wanted)) {
      const ch = await guild.channels.fetch(wanted).catch(() => null);
      if (ch?.isTextBased() && ch.permissionsFor(guild.roles.everyone)?.has('ViewChannel')) return wanted;
    }
    for (const id of allowed) {
      const ch = await guild.channels.fetch(id).catch(() => null);
      if (ch?.isTextBased() && ch.permissionsFor(guild.roles.everyone)?.has('ViewChannel')) return id;
    }
    return null;
  }

  async shadowLog(doc, what) {
    const guild = this.client.guilds.cache.get(doc.guildId) || this.client.guilds.cache.first();
    if (guild) {
      LogService.log(guild, 'Initiative (ombre)', `${doc.type} — ${doc.score ?? '?'}`,
        what, 0xF1C40F).catch(() => {});
    }
    return InitiativeRepository.markStatus(doc._id, 'shadow', { silenceReason: what });
  }

  /** Détection : évalue tous les détecteurs, retient la meilleure occasion. */
  async decide(client) {
    const guild = client.guilds.cache.first();
    if (!guild) return;
    const guard = await this.guardCheck(guild.id);
    if (!guard.ok) {
      // On journalise les silences « structurants » (mode live, garde-fous)
      return;
    }

    const situation = await PulseService.situation(guild.id).catch(() => null);
    if (!situation) return;

    // Pré-check : ne pas planifier une initiative vouée au refus « écart min »
    const lastSent = await InitiativeRepository.lastSentAt(guild.id).catch(() => 0);
    if (lastSent && Date.now() - lastSent < config.initiative.minGapMin * 60_000) return;

    const ctx = {
      guildId: guild.id, client, repo: InitiativeRepository,
      state: { seenAt: this.seenAt, comebacks: this.comebacks },
      recentSent: await InitiativeRepository.sentSince(guild.id, Date.now() - 86400_000).catch(() => []),
    };

    const allowedDets = await this.allowedDetectors();
    const occasions = [];
    for (const det of this.detectors.values()) {
      if (this.disabledDetectors.has(det.id)) continue;
      if (allowedDets && !allowedDets.has(det.id)) continue;
      try {
        const found = await det.evaluate(situation, ctx);
        if (Array.isArray(found)) occasions.push(...found.map(o => ({ ...o, detector: det.id, guildId: guild.id })));
        this.detectorFailures.set(det.id, 0);
      } catch (e) {
        const n = (this.detectorFailures.get(det.id) || 0) + 1;
        this.detectorFailures.set(det.id, n);
        logger.warn(`[Governor] détecteur ${det.id} erreur (${n}/${MAX_DETECTOR_FAILURES}) : ${e.message}`);
        if (n >= MAX_DETECTOR_FAILURES) {
          this.disabledDetectors.add(det.id);
          LogService.log(guild, 'Initiative', 'Détecteur désactivé', `${det.id} : ${MAX_DETECTOR_FAILURES} échecs consécutifs.`, 0xE74C3C).catch(() => {});
        }
      }
    }
    if (!occasions.length) return;

    // Suspension des types à faible poids (phase 4) ; réexploration ~1 fois/20 passages
    const suspended = await InitiativeRepository.suspendedTypes().catch(() => new Set());
    const unexplored = occasions.filter(o => !suspended.has(o.type) || Math.random() < 0.05);
    // Ne laissons pas la même opportunité déjà réservée gagner chaque passage :
    // les suivantes peuvent alors être évaluées et planifiées.
    const taken = await InitiativeRepository.reservedDedupeKeys(unexplored.map(o => o.dedupeKey)).catch(() => new Set());
    const viable = unexplored.filter(o => !taken.has(o.dedupeKey));
    if (!viable.length) return;

    // Score + seuil
    const scored = [];
    for (const o of viable) {
      const { score, parts } = await this.scoreOccasion(o, guild.id, ctx);
      scored.push({ occasion: o, score, parts });
    }
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const threshold = await this.theta(guild.id);

    // Journalise les quasi-occasions (score ≥ moitié du seuil), plafond 200/j
    const half = threshold / 2;
    const consideredCount = await InitiativeRepository.consideredToday(guild.id).catch(() => 0);
    if (best.score < half && consideredCount < 200) {
      await InitiativeRepository.reserve({
        guildId: guild.id, type: best.occasion.type, family: best.occasion.family,
        dedupeKey: `considered:${best.occasion.dedupeKey}:${Date.now()}`,
        facts: best.occasion.facts, score: best.score, scoreParts: best.parts,
        status: 'considered', silenceReason: `score ${best.score} < seuil ${Math.round(threshold * 100) / 100}`,
      }).catch(() => null);
      return;
    }

    if (best.score < threshold) {
      if (!this._shouldLogSkip(best.occasion.dedupeKey)) return;
      return InitiativeRepository.reserve({
        guildId: guild.id, type: best.occasion.type, family: best.occasion.family,
        dedupeKey: `skipped:${best.occasion.dedupeKey}:${Math.floor(Date.now() / 600_000)}`,
        facts: best.occasion.facts, score: best.score, scoreParts: best.parts,
        status: 'skipped', silenceReason: `score ${best.score} < seuil ${Math.round(threshold * 100) / 100}`,
      }).catch(() => null);
    }

    // Choix de l'action candidate : la première dont le coût tient dans la trésorerie
    let chosen = null;
    let treasuryBlocked = false;
    for (const cand of best.occasion.candidateActions?.length ? best.occasion.candidateActions : [{ action: 'say', params: {} }]) {
      const a = this.actions.get(cand.action) || this.actions.get('say');
      if (!a) continue;
      const cost = typeof a.effectiveCost === 'function' ? a.effectiveCost(cand.params || {}) : a.cost;
      const caps = await this.capsOk(guild.id, { cost });
      if (caps.ok) { chosen = { cand, action: a }; break; }
      if (/trésorerie/.test(caps.reason)) treasuryBlocked = true;
      else break; // plafond journalier/hebdo : aucune action ne passe
    }
    if (!chosen) {
      if (!this._shouldLogSkip(best.occasion.dedupeKey)) return;
      return InitiativeRepository.reserve({
        guildId: guild.id, type: best.occasion.type, family: best.occasion.family,
        dedupeKey: `skipped:${best.occasion.dedupeKey}:${Math.floor(Date.now() / 600_000)}`,
        facts: best.occasion.facts, score: best.score, scoreParts: best.parts,
        status: 'skipped',
        silenceReason: treasuryBlocked ? 'trésorerie du jour épuisée' : 'plafonds atteints',
      }).catch(() => null);
    }
    const { cand, action } = chosen;

    // Réservation atomique : déduplique tout double déclenchement
    const scheduledFor = Date.now() + (60_000 + Math.floor(Math.random() * 11 * 60_000)); // 1-12 min
    const doc = await InitiativeRepository.reserve({
      guildId: guild.id, type: best.occasion.type, family: best.occasion.family,
      dedupeKey: best.occasion.dedupeKey,
      facts: { ...best.occasion.facts, _occasion: best.occasion, _actionParams: cand.params || {} },
      action: action.id, score: best.score, scoreParts: best.parts,
      channelId: best.occasion.targets?.channelId || null,
      status: 'scheduled', scheduledFor,
    });
    if (!doc) return; // déjà pris — silence normal

    if (guard.mode === 'shadow') {
      // En ombre : pas de planification, juste la trace de ce qui serait fait
      return this.shadowLog({ ...doc.toObject ? doc.toObject() : doc, guildId: guild.id },
        `planifierait ${action.id} pour ${best.occasion.type} (score ${best.score})`);
    }

    logger.info(`[Governor] ${best.occasion.type} planifié (${action.id}, score ${best.score}) en ${Math.round((scheduledFor - Date.now()) / 60000)} min`);
  }

  /** Mesure des résultats 30 min après envoi → outcome + adaptation. */
  async measureOutcomes(client) {
    const due = await InitiativeRepository.sentAwaitingOutcome(config.initiative.measurementDelayMin * 60_000);
    for (const doc of due.slice(0, 5)) { // borné : au plus 5 mesures par passage
      try {
        if (!doc.messageId) { // action sans message (launchEvent…) : mesure neutre
          await InitiativeRepository.saveOutcome(doc._id, { score: 0.5, measuredAt: Date.now(), note: 'action sans message' });
          continue;
        }
        const channel = await client.channels.fetch(doc.channelId).catch(() => null);
        if (!channel?.isTextBased()) {
          await InitiativeRepository.saveOutcome(doc._id, { score: 0, measuredAt: Date.now(), note: 'salon introuvable' });
          await InitiativeRepository.adaptStat(`type:${doc.type}`, 0).catch(() => {});
          continue;
        }
        const message = await channel.messages.fetch(doc.messageId).catch(() => null);
        if (!message) {
          await InitiativeRepository.saveOutcome(doc._id, { score: 0.3, measuredAt: Date.now(), note: 'message supprimé' });
          continue;
        }
        const reactions = message.reactions?.cache?.reduce((n, r) => n + (r.count || 0), 0) || 0;
        // Réponses : messages non-bot dans les 30 min suivant l'envoi
        const after = await channel.messages.fetch({ after: doc.messageId, limit: 50 }).catch(() => null);
        const replies = after ? [...after.values()].filter(m => !m.author.bot && m.createdTimestamp < doc.sentAt + config.initiative.measurementDelayMin * 60_000).length : 0;
        const participants = after ? new Set([...after.values()].filter(m => !m.author.bot).map(m => m.author.id)).size : 0;
        const score = Math.min(1, reactions * 0.15 + replies * 0.1 + Math.min(participants, 3) * 0.1);
        await InitiativeRepository.saveOutcome(doc._id, {
          reactions, replies, participants,
          score: Math.round(score * 100) / 100, measuredAt: Date.now(),
        });
        // Adaptation : poids du type et du salon (phase 4, borné)
        await InitiativeRepository.adaptStat(`type:${doc.type}`, score).catch(() => {});
        if (doc.channelId) await InitiativeRepository.adaptStat(`channel:${doc.channelId}`, score).catch(() => {});
      } catch (e) {
        logger.warn(`[Governor] mesure ${doc._id} : ${e.message}`);
      }
    }
  }

  /** État pour /ai statut. */
  async status(guildId) {
    const mode = await this.mode();
    const repo = await InitiativeRepository.status(guildId).catch(() => ({}));
    return { mode, enabled: await Features.isEnabled('initiatives').catch(() => false), ...repo };
  }
}

module.exports = new InitiativeGovernor();
