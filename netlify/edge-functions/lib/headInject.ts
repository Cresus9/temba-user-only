/**
 * Head-only SEO rewrite of the SPA shell (index.html) for normal browsers.
 *
 * extractSeoHead() takes, from the crawler snapshot that og-tags builds for a
 * path, only the tags that matter for search and sharing: <title>, meta
 * description and robots, canonical, og:* and twitter:* metas and the JSON-LD
 * scripts. injectSeoHead() removes the shell's own copies of those same tags
 * (only the ones the snapshot provides, so e.g. twitter:site stays) and adds
 * the snapshot's before </head>.
 *
 * Everything from </head> on (body, #root, scripts) is returned byte for byte,
 * so React hydration and tracking are untouched. Plain string work, no DOM
 * and no HTMLRewriter: the shell is our own index.html, and this runs the same
 * on Netlify Edge (Deno) and in vitest (Node).
 */

const TITLE_RE = /<title\b[^>]*>[\s\S]*?<\/title>/gi;
const META_RE = /<meta\s+(name|property)="([^"]+)"[^>]*>/gi;
const CANONICAL_RE = /<link\s+rel="canonical"[^>]*>/gi;
const JSONLD_RE = /<script\s+type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi;

const SEO_META = (attr: string, key: string) =>
  (attr.toLowerCase() === "name" && /^(description|robots|twitter:.+)$/i.test(key)) ||
  (attr.toLowerCase() === "property" && /^og:.+$/i.test(key));

function headOf(html: string): { head: string; end: number } | null {
  const end = html.search(/<\/head>/i);
  if (end < 0) return null;
  return { head: html.slice(0, end), end };
}

/** SEO tags of a crawler snapshot, one per line. "" when the page has no <head>. */
export function extractSeoHead(snapshotHtml: string): string {
  const h = headOf(snapshotHtml);
  if (!h) return "";
  const out: string[] = [];
  const title = h.head.match(TITLE_RE)?.[0];
  if (title) out.push(title);
  for (const m of h.head.matchAll(META_RE)) {
    if (SEO_META(m[1], m[2])) out.push(m[0]);
  }
  const canonical = h.head.match(CANONICAL_RE)?.[0];
  if (canonical) out.push(canonical);
  for (const m of h.head.matchAll(JSONLD_RE)) out.push(m[0]);
  return out.join("\n    ");
}

function metaKey(attr: string, key: string) {
  return `${attr.toLowerCase()}:${key.toLowerCase()}`;
}

/** The shell with its SEO head tags replaced by seoHead. Body untouched. */
export function injectSeoHead(shellHtml: string, seoHead: string): string {
  const h = headOf(shellHtml);
  if (!h || !seoHead.trim()) return shellHtml;
  const provided = new Set<string>();
  for (const m of seoHead.matchAll(META_RE)) provided.add(metaKey(m[1], m[2]));
  const hasTitle = new RegExp(TITLE_RE.source, "i").test(seoHead);
  const hasCanonical = new RegExp(CANONICAL_RE.source, "i").test(seoHead);
  const hasJsonLd = new RegExp(JSONLD_RE.source, "i").test(seoHead);

  let head = h.head;
  if (hasTitle) head = head.replace(TITLE_RE, "");
  if (hasCanonical) head = head.replace(CANONICAL_RE, "");
  if (hasJsonLd) head = head.replace(JSONLD_RE, "");
  head = head.replace(META_RE, (tag, attr: string, key: string) =>
    provided.has(metaKey(attr, key)) ? "" : tag
  );
  // Drop the blank lines left by removed tags.
  head = head.replace(/\n[ \t]*(?=\n)/g, "");
  return `${head.replace(/\s*$/, "")}\n    ${seoHead}\n  ${shellHtml.slice(h.end)}`;
}
