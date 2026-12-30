export interface PublicOrganizerDisplay {
  business_name: string;
  logo_url: string | null;
  slug: string | null;
  verified: boolean;
  isUnclaimed?: boolean;
  fromBaseProfile?: boolean;
}

export function mapUnclaimedOrganizerToDisplay(row: {
  name: string;
  logo_url?: string | null;
  slug?: string | null;
}): PublicOrganizerDisplay {
  return {
    business_name: row.name,
    logo_url: row.logo_url ?? null,
    slug: row.slug ?? null,
    // Unclaimed profiles must never display "Organisateur vérifié"
    verified: false,
    isUnclaimed: true,
  };
}
