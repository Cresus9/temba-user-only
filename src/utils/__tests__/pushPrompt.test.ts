import { describe, expect, it } from 'vitest';
import { shouldOfferPushPrompt } from '../pushPrompt';

const base = { signedIn: true, supported: true, permission: 'default', dismissedAt: null, now: new Date('2026-12-04T12:00:00Z') };

describe('shouldOfferPushPrompt', () => {
  it('offers to signed-in buyers who were never asked', () => {
    expect(shouldOfferPushPrompt(base)).toBe(true);
  });
  it('never offers to guests or unsupported browsers', () => {
    expect(shouldOfferPushPrompt({ ...base, signedIn: false })).toBe(false);
    expect(shouldOfferPushPrompt({ ...base, supported: false })).toBe(false);
  });
  it('respects a browser decision', () => {
    expect(shouldOfferPushPrompt({ ...base, permission: 'granted' })).toBe(false);
    expect(shouldOfferPushPrompt({ ...base, permission: 'denied' })).toBe(false);
  });
  it('snoozes 30 days after « Plus tard »', () => {
    expect(shouldOfferPushPrompt({ ...base, dismissedAt: '2026-11-20T12:00:00Z' })).toBe(false);
    expect(shouldOfferPushPrompt({ ...base, dismissedAt: '2026-10-01T12:00:00Z' })).toBe(true);
  });
});
