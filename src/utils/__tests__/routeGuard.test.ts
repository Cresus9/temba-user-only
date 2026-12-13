import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STATIC_HTML_FILES, isKnownSpaRoute, normalizePath, toNotFoundShell } from '../../../netlify/edge-functions/lib/spaRoutes';

/** Every <Route path="..."> of the React router, as a concrete URL path. */
function routerPaths(): string[] {
  const source = readFileSync('src/routes/index.tsx', 'utf8');
  const paths = [...source.matchAll(/path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*');
  return paths.map((p) => p.replace(/:[A-Za-z]+/g, 'sample').replace(/\/\*$/, '/sample'));
}

describe('route guard: known pages', () => {
  it('knows every route of the React router (zero valid pages answer 404)', () => {
    const paths = routerPaths();
    expect(paths.length).toBeGreaterThan(40);
    const missing = paths.filter((p) => !isKnownSpaRoute(p));
    expect(missing).toEqual([]);
  });

  it('knows the pages named in the SEO brief and the files served as is', () => {
    for (const p of [
      '/', '/e/festival-de-la-zone-1', '/events/0a5d63d0-0000-4000-8000-000000000000', '/event/abc', '/events', '/artists', '/artists/floby',
      '/venues', '/venues/espace-fatims', '/categories', '/categories/concerts-de-musique', '/ouagadougou', '/ouagadougou/concerts',
      '/bobo-dioulasso/concerts', '/ce-weekend', '/blog', '/blog/post/un-article', '/blog/category/x', '/tags/afrobeat', '/w/zone-1', '/ref/CODE',
      '/og/e/zone-1.jpg', '/assets/index-abc.js', '/profile/my-tickets', '/checkout', '/login', '/payment/abc', '/organizers/odg-group',
      '/.well-known/assetlinks.json', '/photos/a.jpg', '/email/symbol-purple.png', '/support/123',
    ]) {
      expect(isKnownSpaRoute(p), p).toBe(true);
    }
  });

  it('ignores case and a trailing slash like the router does', () => {
    expect(isKnownSpaRoute('/Ouagadougou/')).toBe(true);
    expect(isKnownSpaRoute('/artists/')).toBe(true);
    expect(normalizePath('/Artists//Floby/')).toBe('/artists/floby');
  });

  it('does not know made-up paths', () => {
    for (const p of [
      '/this-page-does-not-exist-xyz', '/llms-full.txt', '/artists/a/b', '/venues/a/b', '/e/a/b', '/blog/un-article', '/events/a/b', '/ouagadougou/jazz',
      '/wp-login.php', '/admin/login', '/sitemap-old.xml',
    ]) {
      expect(isKnownSpaRoute(p), p).toBe(false);
    }
  });

  it('lists every .html file of public/ as a real file (never turned into a 404)', () => {
    const html = readdirSync('public').filter((f) => f.endsWith('.html')).map((f) => '/' + f);
    for (const f of html) expect(STATIC_HTML_FILES).toContain(f);
  });
});

describe('toNotFoundShell', () => {
  it('drops the home canonical and sets noindex', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('rel="canonical" href="https://tembas.com/"');
    const out = toNotFoundShell(html);
    expect(out).not.toMatch(/rel=["']canonical["']/);
    expect(out).toContain('<meta name="robots" content="noindex" />');
    expect(out).not.toContain('index, follow');
    expect(out).toContain('<div id="root">');
  });
});
