import assert from 'node:assert/strict';
import test from 'node:test';
import { collectPlaceNews, placeNewsSources } from './place-news.js';

const pm7 = placeNewsSources.find(source => source.id === 'pm7')!;
const before = '2026-12-08T12:58:32.396Z';
const after = '2026-12-08T20:45:00.000Z';
const fixture = '<rss version="2.0"><channel><title>PM7</title><item>'
  + '<title>Czekoladowe Warsztaty</title>'
  + '<link>https://przedszkole7.sosnowiec.pl/czekoladowe-warsztaty/</link>'
  + '<pubDate>Tue, 08 Dec 2026 15:16:01 +0000</pubDate>'
  + '</item></channel></rss>';

test('publishes the new PM7 article and retains it when a source fails', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, pm7.feedUrl);
    return new Response(fixture);
  });
  const active = new Set<string>([pm7.placeId]);
  const fresh = await collectPlaceNews({ updates: [], sources: [] }, active, before);
  assert.equal(fresh.publication.updates[0]?.title, 'Czekoladowe Warsztaty');
  assert.equal(fresh.publication.updates[0]?.publishedAt, '2026-12-08T15:16:01.000Z');

  for (const [body, status] of [['<html>Service unavailable</html>', 200], ['', 503]] as const) {
    mock.mock.mockImplementation(async () => new Response(body, { status }));
    const failed = await collectPlaceNews(fresh.publication, active, after);
    assert.deepEqual(failed.publication.updates, fresh.publication.updates);
    assert.equal(failed.publication.sources.find(source => source.id === pm7.id)?.status, 'unavailable');
    assert.equal(failed.publication.sources.find(source => source.id === pm7.id)?.lastSuccessfulSyncAt, before);
  }

  mock.mock.mockImplementation(async () => new Response('<rss version="2.0"><channel><title>PM7</title></channel></rss>'));
  const empty = await collectPlaceNews(fresh.publication, active, after);
  assert.equal(empty.publication.sources.find(source => source.id === pm7.id)?.status, 'available');
  assert.deepEqual(empty.publication.updates, fresh.publication.updates);
});
