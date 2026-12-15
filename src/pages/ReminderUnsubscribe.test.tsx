import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ReminderUnsubscribe from './ReminderUnsubscribe';

const invoke = vi.fn();
vi.mock('../lib/supabase-client', () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock('../components/SEO/PageSEO', () => ({ default: () => null }));

const renderAt = (url: string) => render(<MemoryRouter initialEntries={[url]}><ReminderUnsubscribe /></MemoryRouter>);

describe('ReminderUnsubscribe', () => {
  beforeEach(() => invoke.mockReset());

  it('asks for confirmation, then calls the function with the signed values', async () => {
    invoke.mockResolvedValue({ data: { status: 'unsubscribed' }, error: null });
    renderAt('/rappels/desabonnement?e=YUBleGFtcGxlLmNvbQ&s=abc');
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(screen.getByText('C’est noté')).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith('send-checkout-reminders', { body: { action: 'unsubscribe', e: 'YUBleGFtcGxlLmNvbQ', s: 'abc' } });
  });

  it('shows an error when the link is rejected', async () => {
    invoke.mockResolvedValue({ data: { status: 'invalid' }, error: null });
    renderAt('/rappels/desabonnement?e=x&s=y');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  });

  it('shows an incomplete-link message without parameters', () => {
    renderAt('/rappels/desabonnement');
    expect(screen.getByText('Lien incomplet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
  });
});
