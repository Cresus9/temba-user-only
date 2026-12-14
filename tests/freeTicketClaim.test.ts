import { describe, expect, it } from 'vitest';
import { normalizeClaimPhone, validateClaim } from '../supabase/functions/_shared/freeTicketClaim';

describe('normalizeClaimPhone', () => {
  it('adds +226 to an 8 digit Burkina number', () => {
    expect(normalizeClaimPhone('70 12 34 56')).toBe('+22670123456');
  });
  it('keeps numbers that already carry the country code', () => {
    expect(normalizeClaimPhone('+226 70 12 34 56')).toBe('+22670123456');
    expect(normalizeClaimPhone('22670123456')).toBe('+22670123456');
    expect(normalizeClaimPhone('0022670123456')).toBe('+22670123456');
    expect(normalizeClaimPhone('+33612345678')).toBe('+33612345678');
  });
  it('refuses numbers it would have to guess', () => {
    expect(normalizeClaimPhone('')).toBeNull();
    expect(normalizeClaimPhone('0612345678')).toBeNull();
    expect(normalizeClaimPhone('1234567')).toBeNull();
    expect(normalizeClaimPhone('+2267012345')).toBeNull();
    expect(normalizeClaimPhone('+1234567890123456')).toBeNull();
  });
});

describe('validateClaim', () => {
  it('accepts a name with a phone', () => {
    const r = validateClaim({ name: '  Awa   Traoré ', phone: '70123456' });
    expect(r.ok).toBe(true);
    expect(r.name).toBe('Awa Traoré');
    expect(r.phone).toBe('+22670123456');
    expect(r.email).toBeNull();
  });
  it('accepts a name with an e-mail and lowercases it', () => {
    const r = validateClaim({ name: 'Awa', email: 'Awa@Exemple.COM' });
    expect(r.ok).toBe(true);
    expect(r.email).toBe('awa@exemple.com');
  });
  it('asks for a contact and a name', () => {
    const r = validateClaim({ name: 'A' });
    expect(r.ok).toBe(false);
    expect(r.fieldErrors.name).toBeTruthy();
    expect(r.fieldErrors.contact).toBeTruthy();
  });
  it('flags a bad phone and a bad e-mail', () => {
    const r = validateClaim({ name: 'Awa Traoré', phone: '123', email: 'pas-un-email' });
    expect(r.fieldErrors.phone).toBeTruthy();
    expect(r.fieldErrors.email).toBeTruthy();
  });
});
