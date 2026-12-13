import type { Context } from "https://edge.netlify.com";
import { isKnownSpaRoute, toNotFoundShell } from "./lib/spaRoutes.ts";

/**
 * Real HTTP 404 for paths that are not pages of the site.
 *
 * The SPA catch-all in netlify.toml (/* -> /index.html, 200) answers every
 * unknown URL with the home page shell and its canonical to "/", which Google
 * reads as a soft 404 ("/llms-full.txt", "/this-page-does-not-exist"). Here:
 *
 * - a known page, or a section served as is: untouched (context.next());
 * - anything else: context.next() decides. A real file (llms.txt, sitemap.xml,
 *   images…) goes through as it is. When the answer is the HTML shell, the
 *   same page is sent with status 404, noindex and without the home canonical,
 *   so people still see the app's "Page introuvable" screen.
 *
 * Declared last in netlify.toml: og-tags (crawler HTML, its own 404s) runs
 * first on the paths they share.
 */

const SHELL_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "public, max-age=0, must-revalidate",
  "X-Robots-Tag": "noindex",
};

export default async function handler(request: Request, context: Context) {
  if (request.method !== "GET" && request.method !== "HEAD") return context.next();
  const { pathname } = new URL(request.url);
  if (isKnownSpaRoute(pathname)) return context.next();

  const response = await context.next();
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !type.toLowerCase().includes("text/html")) return response;

  const html = await response.text();
  const shell = toNotFoundShell(html);
  return new Response(request.method === "HEAD" ? null : shell, { status: 404, headers: SHELL_HEADERS });
}
