const NexusContextService = require('../NexusContextService');

module.exports = {
  name: 'getCommandHelp',
  description: 'Aide sur les commandes de Nexus : catalogue ou description d\'une commande/catégorie',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Nom de commande, catégorie ou "all"' },
    },
  },
  execute(args) {
    return NexusContextService.getCommands(args.query || 'all');
  },
};
