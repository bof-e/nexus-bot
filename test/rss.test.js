const { test } = require('node:test');
const assert = require('node:assert/strict');
const RSSService = require('../src/services/RSSService');

test('RSSService.normalizeFeedUrl : gère Steam, URL publiques et rejette les hôtes privés', () => {
  assert.deepEqual(
    RSSService.normalizeFeedUrl('steam:230410'),
    { ok: true, url: 'https://store.steampowered.com/feeds/news/app/230410/' }
  );

  assert.deepEqual(
    RSSService.normalizeFeedUrl('https://store.steampowered.com/app/230410/Warframe/'),
    { ok: true, url: 'https://store.steampowered.com/feeds/news/app/230410/' }
  );

  const valid = RSSService.normalizeFeedUrl('https://genshin-feed.com/feed/atom-fr-updates.xml');
  assert.equal(valid.ok, true);
  assert.equal(valid.url, 'https://genshin-feed.com/feed/atom-fr-updates.xml');

  for (const bad of [
    '',
    'not-a-url',
    'ftp://example.com/feed.xml',
    'http://localhost:3000/rss',
    'http://127.0.0.1/rss',
    'http://169.254.169.254/latest/meta-data',
    'http://192.168.1.10/feed.xml',
    'http://10.0.0.1/feed.xml',
  ]) {
    const res = RSSService.normalizeFeedUrl(bad);
    assert.equal(res.ok, false, `devrait rejeter : ${bad}`);
  }
});

test('RSSService.stripHtml : nettoie les balises et entités HTML', () => {
  const html = '<p>Patch <b>1.5</b> &amp; équilibrages<br/>Nouveau mode &quot;Ranked&quot;</p><script>alert(1)</script>';
  const clean = RSSService.stripHtml(html);
  assert.equal(clean, 'Patch 1.5 & équilibrages\nNouveau mode "Ranked"');
});

test('RSSService.extractItemMeta : extrait date ISO/pubDate, clé unique et fallback sans date', () => {
  const now = 1_700_000_000_000;
  const atom = RSSService.extractItemMeta({
    id: 'atom-123',
    title: '  Update 38.5  ',
    link: 'https://example.com/38-5',
    isoDate: '2026-04-08T05:00:00.000Z',
    content: '<p>Contenu <b>propre</b></p>',
  }, now);
  assert.equal(atom.itemKey, 'atom-123');
  assert.equal(atom.title, 'Update 38.5');
  assert.equal(atom.updateTime, Date.parse('2026-04-08T05:00:00.000Z'));
  assert.equal(atom.cleanText, 'Contenu propre');

  const noDate = RSSService.extractItemMeta({
    guid: 'guid-xyz',
    title: 'Hotfix',
    pubDate: 'invalid-date',
  }, now);
  assert.equal(noDate.updateTime, now);
  assert.equal(noDate.itemKey, 'guid-xyz');
});
