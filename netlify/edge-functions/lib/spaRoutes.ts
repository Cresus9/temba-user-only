/**
 * Which URL paths are real pages of the site. Plain TypeScript: no Deno, Node
 * or DOM APIs. Used by the route-guard edge function to answer a real HTTP 404
 * (instead of the SPA shell with a 200) for paths that match nothing.
 *
 * Keep in step with src/routes/index.tsx. src/utils/__tests__/routeGuard.test.ts
 * reads that file and fails when a route there is not known here.
 */

import { LANDING_PAGES } from "./landingPages.ts";

/** City hubs (src/data/cityLandings.ts). */
const CITY_SLUGS = ["ouagadougou", "bobo-dioulasso", "abidjan", "dakar"];

/** Pages with a fixed path. */
const EXACT_ROUTES = [
  "/",
  "/events",
  "/categories",
  "/login",
  "/signup",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/terms",
  "/privacy",
  "/contact",
  "/cookies",
  "/about",
  "/preview/app-mobile",
  "/account-deletion",
  "/referrals",
  "/blog",
  "/blog/search",
  "/organizers",
  "/artists",
  "/venues",
  "/attractions",
  "/test/categories",
  "/test/notifications",
  "/debug/notifications",
  "/dev/compte",
  "/dev/billets-recus",
  "/find-tickets",
  "/rappels/desabonnement",
  "/payment/success",
  "/payment/cancelled",
  "/dashboard",
  "/profile",
  "/checkout",
  "/support",
  "/notifications",
];

/** Pages with one dynamic segment: "/e/:id" is written "/e". */
const ONE_SEGMENT_PREFIXES = [
  "/e",
  "/event",
  "/events",
  "/categories",
  "/ref",
  "/blog/post",
  "/blog/category",
  "/blog/tag",
  "/blog/author",
  "/organizers",
  "/artists",
  "/venues",
  "/tags",
  "/verify",
  "/verify-order",
  "/guest/tickets",
  "/t",
  "/billet-offert",
  "/w",
  "/payment",
  "/booking/confirmation",
  "/support",
];

/** Whole sections: everything below is served as is (profile tabs, images, assets). */
const SECTION_PREFIXES = ["/profile", "/og", "/assets", "/photos", "/email", "/.well-known", "/.netlify"];

/**
 * Real files that are served as HTML. Without this the guard would take them for
 * the SPA shell. Every .html file in public/ must be listed (checked by a test).
 */
export const STATIC_HTML_FILES = ["/google45499693bf4ae115.html", "/index.html"];

export function normalizePath(pathname: string): string {
  let p = String(pathname || "/").split("?")[0].split("#")[0];
  try {
    p = decodeURI(p);
  } catch {
    // keep the raw path
  }
  p = p.toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p || "/";
}

const EXACT = new Set<string>([
  ...EXACT_ROUTES,
  ...LANDING_PAGES.map((page) => page.path),
  ...CITY_SLUGS.map((slug) => `/${slug}`),
  ...STATIC_HTML_FILES,
]);

/** True when the path is a page of the site (or a section served as is). */
export function isKnownSpaRoute(pathname: string): boolean {
  const p = normalizePath(pathname);
  if (EXACT.has(p)) return true;
  if (SECTION_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) return true;
  const slash = p.lastIndexOf("/");
  if (slash > 0) {
    const parent = p.slice(0, slash);
    const leaf = p.slice(slash + 1);
    if (leaf && ONE_SEGMENT_PREFIXES.includes(parent)) return true;
  }
  return false;
}

/** The SPA shell as a 404 page: noindex, and no canonical pointing to the home page. */
export function toNotFoundShell(html: string): string {
  return html
    .replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, "")
    .replace(/<meta\s+name=["']robots["'][^>]*>/gi, '<meta name="robots" content="noindex" />');
}
