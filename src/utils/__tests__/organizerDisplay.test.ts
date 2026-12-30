import { describe, it, expect } from 'vitest';
import { mapUnclaimedOrganizerToDisplay } from '../organizerDisplay';

describe('mapUnclaimedOrganizerToDisplay', () => {
  it('never marks an unclaimed organizer as verified', () => {
    const out = mapUnclaimedOrganizerToDisplay({
      name: 'Festival Ouistiti d’Or',
      logo_url: 'https://example.com/logo.png',
      slug: 'festival-ouistiti-d-or',
    });
    expect(out).toEqual({
      business_name: 'Festival Ouistiti d’Or',
      logo_url: 'https://example.com/logo.png',
      slug: 'festival-ouistiti-d-or',
      verified: false,
      isUnclaimed: true,
    });
  });

  it('normalizes missing logo and slug to null', () => {
    const out = mapUnclaimedOrganizerToDisplay({ name: 'Collectif Bobo' });
    expect(out.logo_url).toBeNull();
    expect(out.slug).toBeNull();
    expect(out.verified).toBe(false);
  });
});
