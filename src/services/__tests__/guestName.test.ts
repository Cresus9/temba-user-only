import { describe, it, expect } from 'vitest';
import { resolveGuestName, GUEST_FALLBACK_NAME } from '../guestTicketService';

describe('resolveGuestName', () => {
  it('returns Invité for empty, blank, or missing names, and never an empty string', () => {
    expect(GUEST_FALLBACK_NAME).toBe('Invité');
    expect(resolveGuestName('')).toBe('Invité');
    expect(resolveGuestName('   ')).toBe('Invité');
    expect(resolveGuestName(null)).toBe('Invité');
    expect(resolveGuestName(undefined)).toBe('Invité');
  });

  it('keeps a typed name, trimmed', () => {
    expect(resolveGuestName('  Awa Traoré  ')).toBe('Awa Traoré');
  });
});
