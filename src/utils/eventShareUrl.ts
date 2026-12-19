import { normalizeAttributionCode } from '../lib/attribution/rules';
import { eventPublicUrl } from './eventPath';

/**
 * Link a visitor shares for an event: the canonical public URL, plus the
 * sharer's own referral code as ?r= when they have one. Whatever ?r=, ?ref=
 * or deep_link_sub1 is in the page the sharer is looking at (a friend's code,
 * a reseller's code) is never forwarded.
 */
export function buildEventShareUrl(
  event: { id: string; slug?: string | null },
  ownReferralCode?: string | null
): string {
  const base = eventPublicUrl(event);
  const code = normalizeAttributionCode(ownReferralCode);
  return code ? `${base}?r=${encodeURIComponent(code)}` : base;
}

const EVENT_PATH_RE = /^\/(?:e|events?)\/([^/?#]+)\/?$/i;

/**
 * Same as buildEventShareUrl when only the current pathname is known (the
 * mobile navbar). Returns null when the path is not an event page.
 */
export function buildEventShareUrlFromPath(
  pathname: string,
  ownReferralCode?: string | null
): string | null {
  const match = pathname.match(EVENT_PATH_RE);
  if (!match) return null;
  const key = match[1];
  return buildEventShareUrl({ id: key, slug: key }, ownReferralCode);
}
