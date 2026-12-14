import { shortPlace } from './eventGeo';
import { artistPageTitle, clampMetaDescription } from '../../netlify/edge-functions/lib/eventSeo';

export type ArtistSocial = {
  instagram?: string;
  facebook?: string;
  youtube?: string;
  twitter?: string;
  website?: string;
};

export type ArtistSeoShow = {
  id: string;
  title: string;
  date: string;
  location?: string | null;
  slug?: string | null;
};

export function artistCanonicalUrl(slug: string) {
  return `https://tembas.com/artists/${slug}`;
}

export function artistSocialHref(
  kind: keyof ArtistSocial,
  raw: string
): string {
  const v = raw.trim();
  if (/^https?:\/\//i.test(v)) return v;
  const handle = v.replace(/^@/, '').replace(/^\//, '');
  if (kind === 'instagram') return `https://www.instagram.com/${handle}`;
  if (kind === 'facebook') return `https://www.facebook.com/${handle}`;
  if (kind === 'twitter') return `https://twitter.com/${handle}`;
  if (kind === 'youtube') {
    return `https://www.youtube.com/${handle.includes('/') ? handle : `@${handle}`}`;
  }
  return v.startsWith('http') ? v : `https://${v}`;
}

export function artistSameAs(social: ArtistSocial | null | undefined): string[] {
  if (!social) return [];
  const keys: (keyof ArtistSocial)[] = ['instagram', 'facebook', 'youtube', 'twitter', 'website'];
  const urls = keys
    .map((k) => {
      const raw = social[k]?.trim();
      return raw ? artistSocialHref(k, raw) : '';
    })
    .filter(Boolean);
  return Array.from(new Set(urls));
}

/** Meta description of at most 155 characters, cut on a word boundary. */
function clampMeta(text: string) {
  return clampMetaDescription(text);
}

function formatFrDay(iso: string) {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export const ARTIST_ROLE_FR: Record<string, string> = {
  headliner: 'Tête d’affiche',
  opening_act: 'Première partie',
  performer: 'Sur scène',
  dj: 'DJ',
  host: 'Hôte',
  support: 'Support',
  special_guest: 'Invité',
};

function placeLabel(city?: string | null, location?: string | null) {
  const hay = `${city || ''} ${location || ''}`.toLowerCase();
  if (hay.includes('bobo')) return 'Bobo-Dioulasso';
  if (hay.includes('ouaga')) return 'Ouagadougou';
  if (hay.includes('abidjan')) return 'Abidjan';
  if (hay.includes('dakar')) return 'Dakar';
  return city?.trim() || '';
}

/**
 * Artist page title. "concert à …, billets" only when the artist has a real
 * upcoming show (place taken from that show); otherwise
 * "… : biographie, concerts et actualités" (same wording as the crawler HTML).
 */
export function artistSeoTitle(
  name: string,
  opts?: { nextCity?: string | null; nextLocation?: string | null; hasUpcoming?: boolean }
) {
  if (!opts?.hasUpcoming) return artistPageTitle(name, null);
  const place = placeLabel(opts.nextCity, opts.nextLocation);
  if (place) return `${name} — concert à ${place}, billets`;
  return `${name} — concert et billets`;
}

export function artistMetaDescription(opts: {
  name: string;
  bio?: string | null;
  genre?: string | null;
  city?: string | null;
  nextShow?: ArtistSeoShow | null;
}) {
  const { name, bio, genre, city, nextShow } = opts;
  if (nextShow?.title && nextShow.date) {
    const when = formatFrDay(nextShow.date);
    const place = nextShow.location ? ` à ${shortPlace(nextShow.location).label}` : '';
    return clampMeta(
      `${name}${genre ? ` (${genre})` : ''} : « ${nextShow.title} »${when ? ` le ${when}` : ''}${place}. Billets officiels sur Temba.`
    );
  }
  if (bio?.trim()) return clampMeta(bio);
  const where = city ? ` à ${city}` : ' en Afrique de l’Ouest';
  return clampMeta(
    `Fiche officielle de ${name}${genre ? `, ${genre}` : ''} sur Temba${where}. Dates publiées et billets en FCFA (Orange Money, Moov, carte).`
  );
}

export function artistStructuredData(opts: {
  name: string;
  slug: string;
  bio?: string | null;
  genre?: string | null;
  city?: string | null;
  countryCode?: string | null;
  image?: string | null;
  social?: ArtistSocial | null;
  shows?: ArtistSeoShow[];
}) {
  const pageUrl = artistCanonicalUrl(opts.slug);
  const sameAs = artistSameAs(opts.social);
  const person = {
    '@context': 'https://schema.org',
    '@type': ['Person', 'MusicGroup'],
    '@id': pageUrl,
    name: opts.name,
    url: pageUrl,
    image: opts.image || undefined,
    description: opts.bio?.trim() || undefined,
    genre: opts.genre || undefined,
    sameAs: sameAs.length ? sameAs : undefined,
    homeLocation: opts.city
      ? {
          '@type': 'Place',
          name: opts.city,
          address: {
            '@type': 'PostalAddress',
            addressLocality: opts.city,
            addressCountry: opts.countryCode || 'BF',
          },
        }
      : undefined,
    // No performerIn: bare MusicEvent stubs (no offers, endDate, organizer,
    // image…) were read by Google as incomplete Event rich results. Each show
    // carries its full Event markup, with this artist as performer, on its own
    // event page.
  };

  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Accueil', item: 'https://tembas.com/' },
      { '@type': 'ListItem', position: 2, name: 'Artistes', item: 'https://tembas.com/artists' },
      { '@type': 'ListItem', position: 3, name: opts.name, item: pageUrl },
    ],
  };

  // No FAQPage markup: the FAQ is shown on the page, but Google no longer shows
  // FAQ rich results for this kind of site, so it only added thin markup.
  return [breadcrumb, person];
}

export function artistFaqItems(opts: {
  name: string;
  city?: string | null;
  nextShow?: ArtistSeoShow | null;
}): { q: string; a: string }[] {
  const name = opts.name;
  const place = placeLabel(opts.city, opts.nextShow?.location) || 'Ouagadougou';
  const next = opts.nextShow;
  const dateLine =
    next?.title && next.date
      ? `Oui : « ${next.title} » le ${formatFrDay(next.date)}${next.location ? ` à ${shortPlace(next.location).label}` : ''}. Les billets s’achètent sur Temba dès l’ouverture de la vente (Orange Money, Moov, carte).`
      : `${name} n’a pas de date à venir publiée sur Temba pour l’instant. Dès qu’un organisateur publie une date, elle apparaît sur cette fiche.`;
  return [
    {
      q: `Où acheter des billets pour ${name} ?`,
      a: `Sur Temba, fiche officielle ${name}. Les billets de ses concerts sont vendus sur tembas.com dès l’ouverture de la vente, en F CFA.`,
    },
    {
      q: next?.title && next.date ? `${name} en concert à ${place} ?` : `Prochain concert de ${name} ?`,
      a: dateLine,
    },
    {
      q: `Comment payer un concert de ${name} ?`,
      a: `Orange Money (par défaut), puis Moov Money, puis carte. Le billet QR arrive sur votre téléphone après le paiement.`,
    },
  ];
}

export function artistsDirectoryStructuredData(
  artists: { name: string; slug: string }[]
) {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Artistes — Temba',
      url: 'https://tembas.com/artists',
      description:
        'Fiches officielles des artistes programmés sur Temba : dates, concerts et billets en FCFA.',
    },
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Artistes Temba',
      itemListElement: artists.slice(0, 80).map((a, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        url: artistCanonicalUrl(a.slug),
        name: a.name,
      })),
    },
  ];
}
