const embedBuilder        = require('../utils/embedBuilder');
const { MessageFlags }    = require('discord.js');
const lfgCommand          = require('../commands/social/lfg');
const suggestionCommand   = require('../commands/social/suggestion');
const ticketCommand       = require('../commands/social/tickets');
const roleCommand         = require('../commands/admin/reactionrole');
const giveawayCommand     = require('../commands/social/giveaway');
const verifyCommand       = require('../commands/admin/verify');
const tribunalCommand     = require('../commands/social/tribunal');
const PendingActions      = require('../services/ai/PendingActions');
const CooldownManager = require('../services/CooldownManager');
const config = require('../../config');
const logger = require('../utils/logger');

module.exports = {
  name: 'interactionCreate',
  async execute(interaction, client) {
    // ── Boutons ──────────────────────────────────────────────────────────
    if (interaction.isButton()) {
      const id = interaction.customId;
      try {
      if (id.startsWith('ai:'))      return PendingActions.handleButton(interaction);
      if (id.startsWith('modai:')) {
        const LinkModerator = require('../services/ai/LinkModerator');
        return LinkModerator.handleButton(interaction);
      }
      if (id.startsWith('memoire_wipe_')) {
        const memoireCommand = client.commands.get('memoire');
        if (memoireCommand?.handleButton) return memoireCommand.handleButton(interaction);
        return;
      }
      if (id.startsWith('lfg_'))    return lfgCommand.handleButton(interaction);
      if (id.startsWith('sugg_'))   return suggestionCommand.handleButton(interaction);
      if (id.startsWith('ticket_'))   return ticketCommand.handleButton(interaction);
      if (id.startsWith('role_'))     return roleCommand.handleButton(interaction);
      if (id.startsWith('giveaway_')) return giveawayCommand.handleButton(interaction);
      if (id.startsWith('verify_'))   return verifyCommand.handleButton(interaction);
      if (id.startsWith('tribunal_')) return tribunalCommand.handleButton(interaction);
      if (id.startsWith('onb_') || id.startsWith('onbmem_')) {
        return require('../services/OnboardingService').handleButton(interaction);
      }
      if (id.startsWith('riv_')) {
        return require('../commands/social/rivalite').handleButton(interaction);
      }
      if (id.startsWith('hof_del_')) {
        return require('../services/HallOfFameService').handleRemove(interaction);
      }
      if (id.startsWith('tour_')) {
        return require('../commands/social/tournoi').handleButton(interaction);
      }
      if (id.startsWith('ilfg:')) {
        // Bouton « Créer le LFG » d'une initiative : le cliqueur devient propriétaire
        try {
          const game = Buffer.from(id.slice(5), 'base64url').toString('utf8');
          const LFGService = require('../services/LFGService');
          const result = await LFGService.createPost({
            channel: interaction.channel, discordId: interaction.user.id,
            game, description: 'LFG proposé par une initiative Nexus', slots: 4, durationH: 3,
          });
          if (result.error) {
            return interaction.reply({ content: `❌ ${result.message || 'LFG impossible.'}`, flags: MessageFlags.Ephemeral }).catch(() => {});
          }
          return interaction.reply({ content: `✅ LFG **${game}** créé — bonne session !`, flags: MessageFlags.Ephemeral }).catch(() => {});
        } catch (e) {
          logger.warn(`[ilfg] ${e.message}`);
          return interaction.reply({ content: '❌ Impossible de créer le LFG.', flags: MessageFlags.Ephemeral }).catch(() => {});
        }
      }
      if (id.startsWith('govduel:')) {
        return require('../services/DuelService').handleButton(interaction).catch(e => {
          logger.warn(`[govduel] ${e.message}`);
        });
      }
      if (id.startsWith('initiative_optout:')) {
        // « Ne plus me cibler » : le cliqueur se retire du ciblage nominatif
        const repo = require('../database/InitiativeRepository');
        await repo.optOut(interaction.user.id);
        return interaction.reply({
          content: '✅ Tu ne seras plus cité nommément par mes initiatives. Tu restes visible dans les stats agrégées.',
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      // Boutons gérés par collecteurs locaux : si aucun collecteur n'acquitte sous 1,5s,
      // renvoyer une réponse éphémère pour éviter l'échec silencieux côté Discord.
      if (id.startsWith('evt_') || id.startsWith('duel_') || id.startsWith('quiz_')) {
        setTimeout(() => {
          if (!interaction.replied && !interaction.deferred) {
            interaction.reply({ content: '⏳ Cette interaction a expiré ou ne t\'est pas destinée.', flags: MessageFlags.Ephemeral }).catch(() => {});
          }
        }, 1500).unref();
      }
      return;
      } catch (error) {
        logger.error(`[Interaction] Erreur bouton ${id} : ${error.stack || error}`);
        const payload = { content: 'Une erreur est survenue pendant cette action.', flags: MessageFlags.Ephemeral };
        if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => {});
        else await interaction.reply(payload).catch(() => {});
        return;
      }
    }

    // ── Menus contextuels (clic droit sur message/membre) ─────────────
    if (interaction.isContextMenuCommand?.()) {
      const command = client.contextCommands?.get(interaction.commandName);
      if (command) {
        try {
          await command.execute(interaction, client);
        } catch (error) {
          logger.error(`[ContextMenu] Erreur /${interaction.commandName} : ${error.message}`);
          const errEmbed = embedBuilder.error('Erreur', 'Une erreur est survenue.');
          try {
            if (interaction.replied || interaction.deferred) {
              await interaction.followUp({ embeds: [errEmbed], flags: MessageFlags.Ephemeral });
            } else {
              await interaction.reply({ embeds: [errEmbed], flags: MessageFlags.Ephemeral });
            }
          } catch {}
        }
      }
      return;
    }

    // ── Modals (ex: /kb ajouter, /tribunal) ──────────────────────────
    if (interaction.isModalSubmit?.()) {
      if (interaction.customId.startsWith('tribunal_modal_')) {
        try {
          await tribunalCommand.handleModal(interaction);
        } catch (error) {
          logger.error(`[Modal] Tribunal : ${error.message}`);
        }
        return;
      }
      const command = client.commands?.get('kb');
      if (command?.handleModal) {
        try {
          await command.handleModal(interaction, client);
        } catch (error) {
          logger.error(`[Modal] Erreur : ${error.message}`);
        }
      }
      return;
    }

    // ── Autocomplétion des commandes slash ─────────────────────────────
    if (interaction.isAutocomplete?.()) {
      const command = client.commands?.get(interaction.commandName);
      if (command?.autocomplete) {
        try {
          await command.autocomplete(interaction, client);
        } catch (error) {
          logger.debug(`[Autocomplete] /${interaction.commandName} : ${error.message}`);
        }
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = client.commands?.get(interaction.commandName);
    if (!command) {
      logger.warn(`[Interaction] Commande inconnue : ${interaction.commandName}`);
      return interaction.reply({ 
        embeds: [embedBuilder.error('Commande inconnue', 'Cette commande n\'existe pas.')], 
        flags: MessageFlags.Ephemeral 
      }).catch(() => {});
    }

    // Vérification du cooldown
    const subcommand = interaction.options.getSubcommand?.(false);
    const cooldownKey = subcommand ? `${interaction.commandName}:${subcommand}` : interaction.commandName;
    const cooldownSecs = config.cooldowns[cooldownKey] ?? config.cooldowns[interaction.commandName];
    if (cooldownSecs) {
      const { onCooldown, remaining } = CooldownManager.isOnCooldown(
        cooldownKey,
        interaction.user.id,
        cooldownSecs
      );
      if (onCooldown) {
        return interaction.reply({
          embeds: [embedBuilder.error(
            'Cooldown',
            `Cette commande est en cooldown. Réessaie dans **${remaining}s**.`
          )],
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
    }

    try {
      // Exécution de la commande
      await command.execute(interaction, client);
      
      // On ne définit le cooldown que si la commande a réussi
      if (cooldownSecs) CooldownManager.set(cooldownKey, interaction.user.id, cooldownSecs);
    } catch (error) {
      // Si l'interaction a déjà été répondue (Unknown interaction / Already acknowledged),
      // on évite de tenter une réponse qui ferait crasher le bot.
      if (error.code === 10062 || error.code === 40060) {
        logger.warn(`[Interaction] Erreur Discord ignorée (timeout/conflit) sur /${interaction.commandName}`);
        return;
      }

      logger.error(`[Interaction] Erreur commande /${interaction.commandName} par ${interaction.user.username}: ${error.stack}`);

      const errEmbed = embedBuilder.error(
        'Erreur inattendue',
        'Une erreur est survenue. Si le problème persiste, contacte un administrateur.'
      );

      try {
        // Gestion sécurisée de la réponse d'erreur
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ embeds: [errEmbed], flags: MessageFlags.Ephemeral });
        } else {
          await interaction.reply({ embeds: [errEmbed], flags: MessageFlags.Ephemeral });
        }
      } catch (e) {
        // On ne loggue plus l'erreur de réponse si c'est un problème d'interaction déjà traitée
        if (e.code !== 10062 && e.code !== 40060) {
          logger.error(`[Interaction] Impossible de répondre à l'erreur : ${e.message}`);
        }
      }
    }
  },
};
