import { describe, expect, it } from 'vitest';
import { buildEventShareUrl, buildEventShareUrlFromPath } from './eventShareUrl';

const event = { id: '11111111-2222-3333-4444-555555555555', slug: 'festival-bobo-ambiance' };

describe('buildEventShareUrl', () => {
  it('shares the clean canonical URL when logged out', () => {
    expect(buildEventShareUrl(event)).toBe('https://tembas.com/e/festival-bobo-ambiance');
    expect(buildEventShareUrl(event, null)).toBe('https://tembas.com/e/festival-bobo-ambiance');
    expect(buildEventShareUrl(event, '')).toBe('https://tembas.com/e/festival-bobo-ambiance');
  });

  it('appends the sharer own code, normalised', () => {
    expect(buildEventShareUrl(event, ' 3b54fd01 ')).toBe('https://tembas.com/e/festival-bobo-ambiance?r=3B54FD01');
  });

  it('falls back to the event id when there is no slug', () => {
    expect(buildEventShareUrl({ id: event.id }, 'ABC123')).toBe(`https://tembas.com/e/${event.id}?r=ABC123`);
  });

  it('ignores a code that is not a valid code', () => {
    expect(buildEventShareUrl(event, 'a b&c')).toBe('https://tembas.com/e/festival-bobo-ambiance');
  });
});

describe('buildEventShareUrlFromPath', () => {
  it('maps event paths to the canonical URL and drops every foreign query', () => {
    expect(buildEventShareUrlFromPath('/e/festival-bobo-ambiance', null)).toBe('https://tembas.com/e/festival-bobo-ambiance');
    expect(buildEventShareUrlFromPath('/events/festival-bobo-ambiance/', 'MYCODE')).toBe('https://tembas.com/e/festival-bobo-ambiance?r=MYCODE');
    expect(buildEventShareUrlFromPath('/event/festival-bobo-ambiance', 'MYCODE')).toBe('https://tembas.com/e/festival-bobo-ambiance?r=MYCODE');
  });

  it('returns null for pages that are not an event', () => {
    expect(buildEventShareUrlFromPath('/profile/referral', 'MYCODE')).toBeNull();
    expect(buildEventShareUrlFromPath('/', null)).toBeNull();
    expect(buildEventShareUrlFromPath('/e/a/b', null)).toBeNull();
  });
});
