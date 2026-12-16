import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase-client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'anon-key',
}));

import { loadTicketLink, claimTicketLink } from '../ticketLinkService';
import { isKnownSpaRoute } from '../../../netlify/edge-functions/lib/spaRoutes';

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde';

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('ticket link service', () => {
  it('a malformed token is invalid without any network call', async () => {
    expect(await loadTicketLink('abc')).toEqual({ found: false });
    expect(await loadTicketLink(TOKEN + 'x')).toEqual({ found: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('404 from the function is the invalid-link screen', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ found: false }), { status: 404 }));
    expect(await loadTicketLink(TOKEN)).toEqual({ found: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.supabase.co/functions/v1/ticket-link');
    expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
    expect(init.headers.Authorization).toBe('Bearer anon-key');
  });

  it('a server error is an error (retry), not an invalid link', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'Erreur temporaire. Réessayez.' }), { status: 500 }));
    await expect(loadTicketLink(TOKEN)).rejects.toThrow('Erreur temporaire');
  });

  it('claim sends the claim action and returns the result', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ result: 'mismatch' }), { status: 200 }));
    expect(await claimTicketLink(TOKEN)).toEqual({ result: 'mismatch' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: TOKEN, action: 'claim' });
  });
});

describe('route guard knows /t/:token (otherwise Netlify answers 404)', () => {
  it('accepts one segment under /t only', () => {
    expect(isKnownSpaRoute('/t/' + TOKEN)).toBe(true);
    expect(isKnownSpaRoute('/t/' + TOKEN + '/extra')).toBe(false);
  });
});
