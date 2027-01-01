const { SlashCommandBuilder,
  PermissionFlagsBits, MessageFlags } = require('discord.js');
const AIConversationRepository = require('../../database/AIConversationRepository');
const UserRepository           = require('../../database/UserRepository');
const LLMService               = require('../../services/ai/LLMService');
const UsageTracker             = require('../../services/ai/UsageTracker');
const embedBuilder             = require('../../utils/embedBuilder');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('Gestion du système IA de Nexus (admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)

    // Sous-commande : définir le salon IA
    .addSubcommand(sub =>
      sub.setName('salon')
        .setDescription('Définit le salon dédié où Nexus répond à tous les messages.')
        .addChannelOption(opt =>
          opt.setName('canal')
            .setDescription('Laisse vide pour désactiver le salon dédié.')
            .setRequired(false)
        )
    )

    // Sous-commande : effacer l'historique
    .addSubcommand(sub =>
      sub.setName('reset')
        .setDescription('Efface l\'historique de conversation IA d\'un salon (ou de tous).')
        .addStringOption(opt =>
          opt.setName('portée')
            .setDescription('Canal actuel ou tous les canaux ?')
            .setRequired(true)
            .addChoices(
              { name: 'Ce salon uniquement', value: 'channel' },
              { name: 'Tout le serveur',     value: 'all'     }
            )
        )
    )

    // Sous-commande : statut du système IA
    .addSubcommand(sub =>
      sub.setName('statut')
        .setDescription('Affiche l\'état du système IA et des services connectés.')
    ),

  async execute(interaction) {
    try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
    const sub = interaction.options.getSubcommand();

    // ── /ai salon ────────────────────────────────────────────────────
    if (sub === 'salon') {
      const canal = interaction.options.getChannel('canal');

      if (canal) {
        // Vérifier que c'est un salon textuel
        if (!canal.isTextBased()) {
          return interaction.editReply({
            embeds: [embedBuilder.error('Canal invalide', 'Le canal doit être un salon textuel.')],
          });
        }
        await UserRepository.setSetting('ai_channel', canal.id);
        // Mise à jour du config en mémoire
        const config = require('../../../config');
        config.channels.ai = canal.id;

        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Salon IA configuré',
            `Nexus répondra désormais à **tous** les messages dans <#${canal.id}>.\n`
            + `Mentionne-moi n'importe où, ou réponds à un de mes messages pour me parler ailleurs.`
          )],
        });
      } else {
        await UserRepository.setSetting('ai_channel', '');
        const config = require('../../../config');
        config.channels.ai = null;

        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Salon IA désactivé',
            'Le salon dédié a été retiré. Nexus répond toujours aux mentions et réponses directes.'
          )],
        });
      }
    }

    // ── /ai reset ─────────────────────────────────────────────────────
    if (sub === 'reset') {
      const scope = interaction.options.getString('portée');

      if (scope === 'channel') {
        await AIConversationRepository.clear(interaction.channelId);
        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Historique effacé',
            'L\'historique de conversation de ce salon a été remis à zéro. Nexus repart de zéro ici.'
          )],
        });
      }

      if (scope === 'all') {
        const { deletedCount } = await AIConversationRepository.clearAll();
        return interaction.editReply({
          embeds: [embedBuilder.success(
            'Reset global',
            `**${deletedCount ?? '?'}** historique(s) de conversation effacé(s) sur tout le serveur.`
          )],
        });
      }
    }

    // ── /ai statut ────────────────────────────────────────────────
    if (sub === 'statut') {
      const config = require('../../../config');
      const WebSearchService = require('../../services/WebSearchService');
      const st = LLMService.status();

      let searchBackend = '❌ Aucun (DuckDuckGo fallback)';
      if (config.ai?.googleCseKey && config.ai?.googleCseId) {
        searchBackend = '✅ Google Custom Search';
      } else if (config.ai?.serpApiKey) {
        searchBackend = '✅ SerpAPI';
      } else {
        searchBackend = '⚠️ DuckDuckGo (fallback gratuit, résultats limités)';
      }

      const aiChannel = config.channels.ai
        ? `<#${config.channels.ai}>`
        : '_Non configuré_';

      const today = await UsageTracker.getToday().catch(() => null);
      const providerLabel = { deepseek: 'DeepSeek', gemini: 'Gemini (secours)', openrouter: 'OpenRouter (secours)' }[st.provider] || 'Aucun';

      let fallbackLine;
      if (!st.fallback.configured) {
        fallbackLine = 'Désactivé';
      } else if (st.fallback.active && st.fallback.activeUntil) {
        fallbackLine = `Actif jusqu'à <t:${Math.floor(st.fallback.activeUntil.getTime() / 1000)}:t>`;
      } else {
        fallbackLine = 'Configuré, en attente';
      }
      if (st.fallback.lastSwitchAt) {
        fallbackLine += ` · dernière bascule <t:${Math.floor(st.fallback.lastSwitchAt.getTime() / 1000)}:R>`;
      }

      // Mémoire & Embeddings
      let memoryLine = '—';
      try {
        const MemoryItem = require('../../database/models/MemoryItem');
        const EmbeddingService = require('../../services/EmbeddingService');
        const [factsReady, factsPending, kbReady, kbPending] = await Promise.all([
          MemoryItem.countDocuments({ kind: 'user_fact', status: 'ready' }),
          MemoryItem.countDocuments({ kind: 'user_fact', status: 'pending' }),
          MemoryItem.countDocuments({ kind: 'kb_chunk', status: 'ready' }),
          MemoryItem.countDocuments({ kind: 'kb_chunk', status: 'pending' }),
        ]);
        const emb = EmbeddingService.status();
        const embTxt = emb.enabled
          ? (emb.lastError ? `⚠️ ${emb.lastError.slice(0, 60)}` : `✅ ${emb.model} (cache ${emb.cacheSize})`)
          : '❌ Désactivés (repli $text)';
        memoryLine = `Faits : **${factsReady}** prêts / ${factsPending} en attente\nKB : **${kbReady}** prêts / ${kbPending} en attente\nEmbeddings : ${embTxt}`;
      } catch { /* modèle pas encore créé */ }

      const ToolRegistry = require('../../services/ai/ToolRegistry');
      const tStats = ToolRegistry.getStats();
      const lastCallLine = st.lastCallAt
        ? `${st.lastProvider || '?'} (<t:${Math.floor(new Date(st.lastCallAt).getTime() / 1000)}:R>)`
        : '_Aucun depuis le démarrage_';
      const lastErrLine = st.lastError
        ? `\n⚠️ Dernière erreur (${st.lastError.provider || '?'}/${st.lastError.kind}) : ${st.lastError.message.slice(0, 80)}`
        : '';

      // Pouls du serveur (phase 1 — capteur d'ambiance)
      let pulseLine = '_Capteur indisponible_';
      try {
        const PulseService = require('../../services/PulseService');
        const sit = await PulseService.situation(interaction.guildId);
        const moodFr = { mort: '💀 mort', calme: '😴 calme', normal: '🙂 normal', chaud: '🔥 chaud', inconnu: '❔ inconnu' }[sit.mood] || sit.mood;
        pulseLine = `${moodFr} · ~${sit.msgRate} msg/5min (base ${sit.baselineRate ?? '—'}) · ${sit.authors} auteurs · ${sit.voice} en vocal` +
          (sit.playing.length ? `
🎮 ${sit.playing.slice(0, 3).map(g => `${g.game} (${g.n})`).join(' · ')}` : '');
      } catch {}

      const embed = embedBuilder.base(st.enabled ? 0x43B581 : 0xF04747)
        .setTitle('🤖 Statut du système IA')
        .addFields(
          { name: 'Fournisseur actif',   value: providerLabel, inline: true },
          { name: 'Modèle chat',         value: `\`${st.modelChat}\``, inline: true },
          { name: 'Modèle intelligent',  value: `\`${st.modelSmart}\``, inline: true },
          { name: 'Clé DeepSeek',        value: st.deepseekKey ? '✅ Configurée' : '❌ Manquante', inline: true },
          { name: 'Clé Gemini',          value: st.geminiKey ? '✅ Configurée' : '❌ Manquante', inline: true },
          { name: 'Clé OpenRouter',      value: st.openrouterKey ? '✅ Configurée' : '❌ Manquante', inline: true },
          { name: 'Secours',             value: fallbackLine + (st.fallback.providers?.length ? ` (${st.fallback.providers.join(' → ')})` : ''), inline: false },
          { name: 'Dernier appel & Outils', value: `Appel : ${lastCallLine}${lastErrLine}\nOutils : **${tStats.calls}** appels · ${tStats.errors} err. · ${tStats.timeouts} timeouts`, inline: false },
          { name: 'Consommation du jour', value: today
              ? `**${today.requests ?? 0}** requêtes · ${((today.inputTokens ?? 0) + (today.outputTokens ?? 0)).toLocaleString()} tokens · ~${(today.estimatedUsd ?? 0).toFixed(4)} $`
              : '_Aucune requête aujourd\'hui_', inline: false },
          { name: 'Recherche web',       value: searchBackend, inline: false },
          { name: 'Salon IA dédié',      value: aiChannel, inline: false },
          { name: 'Mémoire & Embeddings', value: memoryLine, inline: false },
          { name: 'Pouls du serveur',     value: pulseLine, inline: false },
        );

      // Gouverneur d'initiatives (phases 2-4)
      try {
        const Governor = require('../../services/initiative/InitiativeGovernor');
        const st2 = await Governor.status(interaction.guildId);
        const silences = (st2.lastSilences || []).slice(0, 3)
          .map(s => `• ${s.type || '?'} : ${s.silenceReason || 'silence'}`).join('\n') || '_Aucun silence récent_';
        embed.addFields({
          name: 'Initiatives',
          value: `Mode **${st2.mode}** · feature ${st2.enabled ? 'ON' : 'OFF'}\n` +
            `Aujourd'hui : **${st2.sentToday ?? 0}** envoyées · ${st2.shadowToday ?? 0} en ombre\n` +
            `Derniers silences :\n${silences}`,
          inline: false,
        });
      } catch {}
      embed.setFooter({ text: 'Nexus · /ai salon pour configurer le salon dédié' });

      return interaction.editReply({ embeds: [embed] });
    }
  },
};
