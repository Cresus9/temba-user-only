// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ogTags, { clearHeadSeoCache } from '../../netlify/edge-functions/og-tags';
import { extractSeoHead, injectSeoHead } from '../../netlify/edge-functions/lib/headInject';
import { venueSeoTitle, venueMetaDescription } from '../../src/utils/venueSeo';
import { artistSeoTitle } from '../../src/utils/artistSeo';

/**
 * Head injection for normal browsers: the SPA shell keeps its body and scripts,
 * only the SEO tags of <head> come from the crawler snapshot of the same path.
 */

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const SHELL = `<!DOCTYPE html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="Temba – N°1 billetterie en ligne au Burkina Faso." />
    <meta name="robots" content="index, follow, max-image-preview:large" />
    <meta property="og:title" content="Temba – N°1 Billetterie Burkina Faso" />
    <meta property="og:url" content="https://tembas.com/" />
    <meta name="twitter:site" content="@temba_bf" />
    <meta name="twitter:title" content="Temba – N°1 Billetterie Burkina Faso" />
    <link rel="canonical" href="https://tembas.com/" />
    <script type="application/ld+json">[{"@type":"WebSite","name":"Temba"}]</script>
    <title>Temba – N°1 Billetterie Burkina Faso | Concerts, Festivals &amp; Événements</title>
    <script>window.dataLayer = window.dataLayer || [];</script>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
  </head>
  <body>
    <div id="root"></div>
    <noscript><p>Activez JavaScript.</p></noscript>
  </body>
</html>`;
const BODY = SHELL.slice(SHELL.indexOf('</head>'));

const festaz = {
  id: 'dcb5a05e-3542-47f5-931a-24bf526260be',
  slug: 'festival-de-la-zone-1-5e-edition',
  title: 'Festival de la Zone 1 – 5e édition',
  description: 'Le Festival de la Zone 1 revient pour sa 5e édition à Ouagadougou.',
  image_url: 'https://uwmlagvsivxqocklxbbo.supabase.co/storage/v1/object/public/events/festaz.jpg',
  date: '2099-12-19',
  time: '18:00',
  timezone: 'Africa/Ouagadougou',
  location: 'Lycée Bangré Yiguia, Ouagadougou',
  city: 'Ouagadougou',
  address: null,
  region: null,
  country_code: 'BF',
  currency: 'XOF',
  price: 1000,
  is_permanent: false,
  status: 'PUBLISHED',
  venue_id: null,
  organizer_id: null,
  sales_start_date: null,
  published_date: '2026-11-14T16:03:00+00:00',
  created_at: '2026-10-19T07:09:28+00:00',
  ticket_types: [{ id: 't1', name: 'Entrée standard', price: 1000, available: 500, sales_enabled: false }],
  event_dates: [],
};

const prefe = {
  ...festaz,
  id: 'e2e2e2e2-0000-4000-8000-000000000002',
  slug: 'prefe-awards-2026',
  title: 'PREFE Awards 2026',
  date: '2026-10-23',
  location: 'Salle des fêtes de Ouaga 2000, Ouagadougou',
  venue_id: 'v1',
};

type Row = Record<string, string | number | boolean | null | undefined | object>;
type Ld = Record<string, unknown>;
let events: Row[] = [];
let venues: Row[] = [];
let artists: Row[] = [];
let lineup: Row[] = [];
let organizerProfiles: Row[] = [];
let publicProfiles: Row[] = [];
let supabaseDown = false;

const eq = (q: URLSearchParams, k: string) => q.get(k)?.replace(/^eq\./, '');

function mockSupabase() {
  (globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno = { env: { get: (k: string) => (k === 'SUPABASE_URL' ? 'https://example.supabase.co' : k === 'SUPABASE_ANON_KEY' ? 'anon' : undefined) } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (supabaseDown) return new Response('down', { status: 503 });
      const url = new URL(String(input));
      const table = url.pathname.replace('/rest/v1/', '');
      const q = url.searchParams;
      let rows: Row[] = [];
      if (table === 'events') {
        const id = eq(q, 'id');
        const slug = eq(q, 'slug');
        const venueIn = q.get('venue_id');
        if (id || slug) rows = events.filter((e) => (id && e.id === id) || (slug && e.slug === slug));
        else if (venueIn?.startsWith('in.(')) {
          const ids = venueIn.slice(4, -1).split(',');
          rows = events.filter((e) => ids.includes(String(e.venue_id)));
        } else rows = events;
      } else if (table === 'venues') {
        const slug = eq(q, 'slug');
        const id = eq(q, 'id');
        rows = slug ? venues.filter((v) => v.slug === slug) : id ? venues.filter((v) => v.id === id) : venues;
      } else if (table === 'artists') rows = artists.filter((a) => a.slug === eq(q, 'slug'));
      else if (table === 'event_artists') rows = lineup;
      else if (table === 'organizer_profiles') rows = organizerProfiles.filter((o) => o.organizer_id === eq(q, 'organizer_id'));
      else if (table === 'public_profiles') rows = publicProfiles.filter((p) => p.user_id === eq(q, 'user_id'));
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

let nextCalls = 0;
const shellCtx = () =>
  ({
    next: () => {
      nextCalls += 1;
      return new Response(SHELL, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8', etag: '"shell-v1"' } });
    },
  }) as unknown as Parameters<typeof ogTags>[1];
const get = (path: string, ua = CHROME, init: RequestInit = {}) =>
  ogTags(new Request(`https://tembas.com${path}`, { ...init, headers: { 'user-agent': ua } }), shellCtx());

const titles = (html: string) => [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1]);
const canonicals = (html: string) => [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1]);
const metaDescription = (html: string) => html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
const jsonLd = (html: string): Ld[] =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flat();
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');

beforeEach(() => {
  events = [festaz, prefe];
  venues = [{ id: 'v1', name: 'Salle des fêtes de Ouaga 2000', slug: 'salle-des-f-tes-de-ouaga-2000', city: 'Ouagadougou', address: null, country_code: 'BF', description: '', photos: [] }];
  artists = [];
  lineup = [];
  organizerProfiles = [];
  publicProfiles = [];
  supabaseDown = false;
  nextCalls = 0;
  clearHeadSeoCache();
  mockSupabase();
});
afterEach(() => vi.unstubAllGlobals());

describe('og-tags head injection (normal browsers)', () => {
  it('event page: the title, canonical and Event JSON-LD of the event, body and scripts untouched', async () => {
    const res = await get(`/e/${festaz.slug}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeNull();
    const html = await res.text();
    expect(html.slice(html.indexOf('</head>'))).toBe(BODY);
    expect(titles(html)).toHaveLength(1);
    expect(decode(titles(html)[0])).toContain('Festival de la Zone 1 – 5e édition');
    expect(canonicals(html)).toEqual([`https://tembas.com/e/${festaz.slug}`]);
    expect(metaDescription(html).length).toBeLessThanOrEqual(155);
    expect(html.match(/property="og:url" content="([^"]*)"/)?.[1]).toBe(`https://tembas.com/e/${festaz.slug}`);
    expect(jsonLd(html).some((j) => j['@type'] === 'Event')).toBe(true);
    expect(jsonLd(html).some((j) => j['@type'] === 'WebSite')).toBe(false);
    // Tags the snapshot does not set stay, scripts stay in place.
    expect(html).toContain('<meta name="twitter:site" content="@temba_bf" />');
    expect(html).toContain('<script type="module" crossorigin src="/assets/index-abc123.js"></script>');
    expect(html).toContain('window.dataLayer');
    expect(html).not.toMatch(/Gratuit/i);
    expect(nextCalls).toBe(1);
  });

  it('unknown event: HTTP 404 with noindex, the SPA body still served', async () => {
    const res = await get('/e/cet-evenement-n-existe-pas');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    const html = await res.text();
    expect(html).toContain('<meta name="robots" content="noindex, follow" />');
    expect(html).not.toContain('max-image-preview:large');
    expect(html.slice(html.indexOf('</head>'))).toBe(BODY);
  });

  it('alias (event id instead of slug): 301 to the canonical URL, like crawlers', async () => {
    const res = await get(`/e/${festaz.id}?r=ABC`);
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(`https://tembas.com/e/${festaz.slug}?r=ABC`);
  });

  it('venue with no upcoming date: "concerts, soirées et billets à …" and the last event in the description', async () => {
    const res = await get('/venues/salle-des-f-tes-de-ouaga-2000');
    expect(res.status).toBe(200);
    const html = await res.text();
    const title = decode(titles(html)[0]);
    expect(title).toMatch(/ : concerts, soirées et billets à Ouagadougou \| Temba$/);
    expect(title).not.toContain('événements et billets');
    const description = decode(metaDescription(html));
    expect(description).toContain('Dernier événement');
    expect(description).toContain('PREFE Awards 2026');
    expect(description).toContain('23 octobre 2026');
    expect(description.length).toBeLessThanOrEqual(155);
    expect(canonicals(html)).toEqual(['https://tembas.com/venues/salle-des-f-tes-de-ouaga-2000']);
    expect(html.slice(html.indexOf('</head>'))).toBe(BODY);
  });

  it('venue with an upcoming date keeps "événements et billets"', async () => {
    events = [festaz, prefe, { ...festaz, id: 'e3e3e3e3-0000-4000-8000-000000000003', slug: 'gala-2099', title: 'Gala 2099', venue_id: 'v1' }];
    const html = await (await get('/venues/salle-des-f-tes-de-ouaga-2000')).text();
    expect(decode(titles(html)[0])).toMatch(/ à Ouagadougou — événements et billets \| Temba$/);
  });

  it('unknown venue: 404', async () => {
    const res = await get('/venues/dfyguh');
    expect(res.status).toBe(404);
  });

  it('artist with no upcoming date: "biographie, concerts et actualités"', async () => {
    artists = [{ id: 'a1', slug: 'reman', name: 'Reman', bio: 'Chanteur burkinabè surnommé le Ragbiga.', genre: 'Afropop', city: null, photo_url: null, social_links: {} }];
    const res = await get('/artists/reman');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(decode(titles(html)[0])).toBe('Reman : biographie, concerts et actualités | Temba');
    expect(canonicals(html)).toEqual(['https://tembas.com/artists/reman']);
    expect(html.slice(html.indexOf('</head>'))).toBe(BODY);
  });

  it('artist with an upcoming date keeps "concert à …, billets"', async () => {
    artists = [{ id: 'a1', slug: 'floby', name: 'Floby', bio: 'Artiste burkinabè.', genre: 'Afrobeat', city: 'Ouagadougou', photo_url: null, social_links: null }];
    lineup = [{ role: 'headliner', events: { id: festaz.id, slug: festaz.slug, title: festaz.title, date: '2099-12-19', location: festaz.location, city: 'Ouagadougou', status: 'PUBLISHED', deleted_at: null, is_permanent: false, event_dates: [] } }];
    const html = await (await get('/artists/floby')).text();
    expect(decode(titles(html)[0])).toBe('Floby — concert à Ouagadougou, billets | Temba');
  });

  it('unknown artist: 404', async () => {
    expect((await get('/artists/personne')).status).toBe(404);
  });

  it('Supabase down: the shell is served exactly as before', async () => {
    supabaseDown = true;
    const res = await get(`/e/${festaz.slug}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SHELL);
  });

  it('home and non-GET requests are passed through untouched', async () => {
    expect(await (await get('/')).text()).toBe(SHELL);
    const post = await get(`/e/${festaz.slug}`, CHROME, { method: 'POST', body: 'x' });
    expect(await post.text()).toBe(SHELL);
  });

  it('a crawler name without a word boundary still gets the crawler snapshot', async () => {
    const res = await get(`/e/${festaz.slug}`, 'SomeRandomCrawler/1.0');
    const html = await res.text();
    expect(nextCalls).toBe(0);
    expect(html).toContain('<h1>Festival de la Zone 1 – 5e édition</h1>');
  });
});

describe('Event JSON-LD organizer', () => {
  it('falls back to the organizer account name (public_profiles) when there is no organizer_profiles row', async () => {
    events = [{ ...festaz, organizer_id: 'u-paul' }];
    publicProfiles = [{ user_id: 'u-paul', name: 'Paul' }];
    const html = await (await get(`/e/${festaz.slug}`, GOOGLEBOT)).text();
    const event = jsonLd(html).find((j) => j['@type'] === 'Event');
    expect(event.organizer).toEqual({ '@type': 'Organization', name: 'Paul' });
  });

  it('prefers organizer_profiles.business_name, with the organizer page URL', async () => {
    events = [{ ...festaz, organizer_id: 'u-temba' }];
    organizerProfiles = [{ organizer_id: 'u-temba', business_name: 'Temba', slug: 'temba' }];
    publicProfiles = [{ user_id: 'u-temba', name: 'Compte Temba' }];
    const html = await (await get(`/e/${festaz.slug}`, GOOGLEBOT)).text();
    const event = jsonLd(html).find((j) => j['@type'] === 'Event');
    expect(event.organizer).toEqual({ '@type': 'Organization', name: 'Temba', url: 'https://tembas.com/organizers/temba' });
  });

  it('no organizer at all: left out (never invented)', async () => {
    events = [{ ...festaz, organizer_id: 'u-ghost' }];
    const html = await (await get(`/e/${festaz.slug}`, GOOGLEBOT)).text();
    expect(jsonLd(html).find((j) => j['@type'] === 'Event').organizer).toBeUndefined();
  });
});

describe('headInject helpers', () => {
  it('extracts only the SEO tags and replaces exactly those in the shell', () => {
    const snapshot = '<html><head><meta charset="UTF-8" /><title>A | Temba</title><meta name="description" content="d" /><link rel="canonical" href="https://tembas.com/a" /><meta property="og:title" content="A" /><link rel="icon" href="/x.ico" /></head><body><h1>A</h1></body></html>';
    const head = extractSeoHead(snapshot);
    expect(head).not.toContain('charset');
    expect(head).not.toContain('icon');
    const out = injectSeoHead(SHELL, head);
    expect(titles(out)).toEqual(['A | Temba']);
    expect(canonicals(out)).toEqual(['https://tembas.com/a']);
    expect(out).toContain('<meta name="robots" content="index, follow, max-image-preview:large" />');
    expect(out).toContain('<meta name="twitter:title"');
    // Not in the snapshot: kept as is (real snapshots always set og:url).
    expect(out).toContain('og:url');
    expect(out.slice(out.indexOf('</head>'))).toBe(BODY);
  });

  it('leaves the shell alone when there is nothing to inject', () => {
    expect(injectSeoHead(SHELL, '')).toBe(SHELL);
  });
});

describe('in-app venue and artist SEO text', () => {
  it('venue titles depend on an upcoming date', () => {
    expect(venueSeoTitle('Espace Fatim’s, Ouaga 2000', 'Ouagadougou')).toBe('Espace Fatim’s, Ouaga 2000 : concerts, soirées et billets à Ouagadougou');
    expect(venueSeoTitle('Ciné Burkina', 'Ouagadougou', true)).toBe('Ciné Burkina à Ouagadougou — événements et billets');
  });

  it('venue description names the last event when there is no upcoming date', () => {
    const d = venueMetaDescription({
      name: 'Espace Fatim’s, Ouaga 2000',
      city: 'Ouagadougou',
      nextShow: null,
      lastShow: { id: 'x', title: 'SPICY NIGHT', date: '2026-07-18' },
    });
    expect(d).toContain('« SPICY NIGHT »');
    expect(d).toContain('18 juillet 2026');
    expect(d).toContain('Suivez l’agenda');
    expect(d.length).toBeLessThanOrEqual(155);
    expect(d).not.toMatch(/Gratuit/i);
  });

  it('artist titles depend on an upcoming date', () => {
    expect(artistSeoTitle('MAS-B', { hasUpcoming: false })).toBe('MAS-B : biographie, concerts et actualités');
    expect(artistSeoTitle('MAS-B', { hasUpcoming: true, nextCity: 'Ouagadougou' })).toBe('MAS-B — concert à Ouagadougou, billets');
  });
});
