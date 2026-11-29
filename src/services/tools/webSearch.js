const WebSearchService = require('../WebSearchService');

module.exports = {
  name: 'webSearch',
  description: 'Recherche des informations actuelles sur Internet (prix, dates de sortie, news, classements)',
  kind: 'read',
  requiredPermissions: [],
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Requête précise en français ou en anglais' },
    },
    required: ['query'],
  },
  async execute(args) {
    if (!args.query) return { error: 'paramètre query manquant' };
    const results = await WebSearchService.search(args.query, 4);
    if (!results.length) return 'Aucun résultat trouvé pour "' + args.query + '".';
    return results.map((r, i) =>
      (i + 1) + '. **' + r.title + '**\n' + r.snippet + (r.url ? '\n→ ' + r.url : '')
    ).join('\n\n');
  },
};
