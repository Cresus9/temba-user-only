// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ogTags from '../../netlify/edge-functions/og-tags';
import routeGuard from '../../netlify/edge-functions/route-guard';

/**
 * Runs the real edge handlers with Supabase REST answered from fixtures, the
 * way Netlify calls them. Outside src/ because the handlers use Deno globals.
 */

const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const LONG_DESCRIPTION =
  'Le Festival de la Zone 1 revient pour sa 5e édition avec les plus grands noms de la musique burkinabè, des DJ, des animateurs et des surprises sur deux jours au cœur de Ouagadougou, dans une ambiance familiale et festive.';

const festaz = {
  id: 'dcb5a05e-3542-47f5-931a-24bf526260be',
  slug: 'festival-de-la-zone-1-5e-edition',
  title: 'Festival de la Zone 1 – 5e édition (FESTAZ)',
  description: LONG_DESCRIPTION,
  image_url: 'https://uwmlagvsivxqocklxbbo.supabase.co/storage/v1/object/public/events/festaz.jpg',
  date: '2026-12-19',
  time: '18:00',
  timezone: 'Africa/Ouagadougou',
  location: 'Terrain du Lycée Bangré Yiguia',
  city: 'Ouagadougou',
  address: null,
  region: null,
  country_code: 'BF',
  currency: 'XOF',
  price: 0,
  is_permanent: false,
  status: 'PUBLISHED',
  venue_id: null,
  organizer_id: null,
  sales_start_date: null,
  published_date: '2026-12-10T09:30:00.5+00:00',
  created_at: '2026-12-09T08:00:00+00:00',
  ticket_types: [{ id: 't1', name: 'Entrée', price: 3000, available: 500, sales_enabled: false }],
  event_dates: [
    { date: '2026-12-19', start_time: '18:00', end_time: null, status: 'ACTIVE' },
    { date: '2026-12-20', start_time: '18:00', end_time: null, status: 'ACTIVE' },
  ],
};

type Row = Record<string, string | number | boolean | null | undefined | object>;
type Ld = Record<string, unknown>;
let events: Row[] = [];
let artists: Row[] = [];
let lineup: Row[] = [];

function mockSupabase() {
  (globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://example.supabase.co' : k === 'SUPABASE_ANON_KEY' ? 'anon' : undefined) } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const table = url.pathname.replace('/rest/v1/', '');
      const q = url.searchParams;
      let rows: Row[] = [];
      if (table === 'events') {
        const id = q.get('id')?.replace('eq.', '');
        const slug = q.get('slug')?.replace('eq.', '');
        rows = id || slug ? events.filter((e) => e.id === id || e.slug === slug) : events;
      } else if (table === 'artists') rows = artists.filter((a) => a.slug === q.get('slug')?.replace('eq.', ''));
      else if (table === 'event_artists') rows = lineup;
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

const ctx = (next: () => Response | Promise<Response>) => ({ next }) as unknown as Parameters<typeof ogTags>[1];
const jsonLd = (html: string): Ld[] =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const metaDescription = (html: string) => html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';

beforeEach(() => {
  events = [festaz];
  artists = [];
  lineup = [];
  mockSupabase();
});
afterEach(() => vi.unstubAllGlobals());

describe('og-tags: event page', () => {
  it('caps <meta name="description"> at 155 characters on a word boundary', async () => {
    const res = await ogTags(new Request(`https://tembas.com/e/${festaz.slug}`, { headers: { 'user-agent': GOOGLEBOT } }), ctx(() => new Response('spa')));
    expect(res.status).toBe(200);
    const html = await res.text();
    const description = metaDescription(html);
    expect(description.length).toBeLessThanOrEqual(155);
    expect(description.endsWith('…')).toBe(true);
    expect(description).not.toMatch(/\s…$/);
    expect(html).not.toMatch(/Gratuit/i);
    // The longer share text stays on og:description.
    expect(html.match(/property="og:description" content="([^"]*)"/)?.[1].length).toBeGreaterThan(155);
  });

  it('sales off: Event JSON-LD without offers, with organizer left out (none in the database)', async () => {
    const res = await ogTags(new Request(`https://tembas.com/e/${festaz.slug}`, { headers: { 'user-agent': GOOGLEBOT } }), ctx(() => new Response('spa')));
    const event = jsonLd(await res.text()).find((j) => j['@type'] === 'Event');
    expect(event).toBeTruthy();
    expect(event.offers).toBeUndefined();
    expect(event.organizer).toBeUndefined();
    expect(event.startDate).toBe('2026-12-19T18:00:00+00:00');
    expect(event.endDate).toBe('2026-12-20');
  });

  it('sales on: every offer has availability and validFrom', async () => {
    events = [
      {
        ...festaz,
        sales_start_date: '2026-12-11',
        ticket_types: [
          { id: 't1', name: 'Entrée', price: 3000, available: 500, sales_enabled: true },
          { id: 't2', name: 'VIP', price: 10000, available: 0, sales_enabled: true },
          { id: 't3', name: 'Pass', price: 0, available: 5, sales_enabled: true },
        ],
      },
    ];
    const res = await ogTags(new Request(`https://tembas.com/e/${festaz.slug}`, { headers: { 'user-agent': GOOGLEBOT } }), ctx(() => new Response('spa')));
    const event = jsonLd(await res.text()).find((j) => j['@type'] === 'Event');
    expect((event.offers as Ld[]).map((o) => [o.price, o.availability, o.validFrom])).toEqual([
      [3000, 'https://schema.org/InStock', '2026-12-11T00:00:00+00:00'],
      [10000, 'https://schema.org/SoldOut', '2026-12-11T00:00:00+00:00'],
    ]);
  });
});

describe('og-tags: artist page', () => {
  it('has no performerIn event stubs and no FAQPage', async () => {
    artists = [{ id: 'a1', slug: 'floby', name: 'Floby', bio: 'Artiste burkinabè.', genre: 'Afrobeat', city: 'Ouagadougou', photo_url: null, social_links: null }];
    lineup = [{ role: 'headliner', events: { id: festaz.id, slug: festaz.slug, title: festaz.title, date: '2026-12-19', location: festaz.location, city: 'Ouagadougou', status: 'PUBLISHED', deleted_at: null, is_permanent: false, event_dates: [{ date: '2026-12-19', status: 'ACTIVE' }] } }];
    const res = await ogTags(new Request('https://tembas.com/artists/floby', { headers: { 'user-agent': GOOGLEBOT } }), ctx(() => new Response('spa')));
    expect(res.status).toBe(200);
    const html = await res.text();
    const blocks = jsonLd(html).flat();
    expect(blocks.map((b) => b['@type'])).toEqual(['BreadcrumbList', ['Person', 'MusicGroup']]);
    expect(html).not.toContain('performerIn');
    expect(html).not.toContain('MusicEvent');
    expect(html).not.toContain('FAQPage');
    expect(html).toContain(festaz.title);
    expect(metaDescription(html).length).toBeLessThanOrEqual(155);
  });
});

describe('route-guard', () => {
  const SHELL = readFileSync('index.html', 'utf8');
  const spa = () => new Response(SHELL, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

  it('answers a real 404, noindex and no home canonical, on unknown paths', async () => {
    for (const path of ['/this-page-does-not-exist-xyz', '/llms-full.txt', '/artists/a/b']) {
      const res = await routeGuard(new Request(`https://tembas.com${path}`), ctx(spa));
      expect(res.status, path).toBe(404);
      expect(res.headers.get('x-robots-tag')).toBe('noindex');
      const html = await res.text();
      expect(html).toContain('<meta name="robots" content="noindex" />');
      expect(html).not.toMatch(/rel=["']canonical["']/);
      expect(html).toContain('<div id="root">');
    }
  });

  it('keeps valid pages at 200 (the shell is handed through untouched)', async () => {
    for (const path of ['/', '/e/festival-de-la-zone-1-5e-edition', '/events/abc', '/artists', '/artists/floby', '/venues', '/venues/espace', '/categories/concerts-de-musique', '/ouagadougou', '/ouagadougou/concerts', '/blog', '/blog/post/x', '/profile/my-tickets', '/checkout', '/login']) {
      let called = 0;
      const res = await routeGuard(new Request(`https://tembas.com${path}`), ctx(() => { called++; return spa(); }));
      expect(res.status, path).toBe(200);
      expect(called).toBe(1);
      expect(await res.text()).toContain('rel="canonical" href="https://tembas.com/"');
    }
  });

  it('passes real files through, even outside the page list', async () => {
    const file = (type: string, body: string) => () => new Response(body, { status: 200, headers: { 'content-type': type } });
    for (const [path, type] of [['/llms.txt', 'text/plain'], ['/sitemap.xml', 'application/xml'], ['/blog-sitemap.xml', 'application/xml'], ['/robots.txt', 'text/plain'], ['/favicon.ico', 'image/x-icon'], ['/manifest.json', 'application/json'], ['/temba-app.png', 'image/png']]) {
      const res = await routeGuard(new Request(`https://tembas.com${path}`), ctx(file(type, 'x')));
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type')).toContain(type);
    }
    const google = await routeGuard(new Request('https://tembas.com/google45499693bf4ae115.html'), ctx(file('text/html', 'google-site-verification: google45499693bf4ae115.html')));
    expect(google.status).toBe(200);
  });

  it('does not touch POST requests', async () => {
    const res = await routeGuard(new Request('https://tembas.com/nothing', { method: 'POST' }), ctx(() => new Response('ok', { status: 200 })));
    expect(res.status).toBe(200);
  });
});

describe('netlify.toml and robots.txt', () => {
  const toml = readFileSync('netlify.toml', 'utf8');

  it('runs route-guard on every path except the generated assets, declared after og-tags', () => {
    const guard = toml.indexOf('function = "route-guard"');
    expect(guard).toBeGreaterThan(toml.lastIndexOf('function = "og-tags"'));
    expect(toml.slice(guard)).toMatch(/path = "\/\*"\s+excludedPath = \[[^\]]*"\/assets\/\*"/);
  });

  it('names the search and citation bots as allowed, with no claim about training bots', () => {
    const robots = readFileSync('public/robots.txt', 'utf8');
    const group = robots.split(/\n\s*\n/).find((g) => g.includes('User-agent: Googlebot')) ?? '';
    for (const bot of ['Googlebot', 'bingbot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Perplexity-User', 'Claude-User']) {
      expect(group).toContain(`User-agent: ${bot}`);
    }
    expect(group).toContain('Allow: /');
    expect(robots).not.toMatch(/AI crawlers[^\n]*are allowed/i);
    expect(robots).not.toMatch(/^Disallow: \/organizer$/m);
    expect(robots).toContain('Sitemap: https://tembas.com/sitemap.xml');
  });
});
