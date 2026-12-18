import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const sendOTP = vi.fn();

vi.mock('../services/authService', () => ({
  authService: {
    sendOTP: (...args: unknown[]) => sendOTP(...args),
    verifyOTP: vi.fn(),
    resetPasswordWithPhone: vi.fn(),
  },
}));
vi.mock('../components/SEO/PageSEO', () => ({ default: () => null }));
vi.mock('../components/CountryCodeSelector', () => ({ default: () => <span>+226</span> }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import ForgotPassword from './ForgotPassword';

describe('ForgotPassword OTP channel', () => {
  beforeEach(() => {
    localStorage.clear();
    sendOTP.mockReset();
  });

  it('says the code went out on WhatsApp and can request SMS', async () => {
    sendOTP
      .mockResolvedValueOnce({ success: true, channel: 'whatsapp', phone: '+22670123456' })
      .mockResolvedValueOnce({ success: true, channel: 'sms', phone: '+22670123456' });

    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/forgot-password?method=phone']}>
        <ForgotPassword />
      </MemoryRouter>,
    );

    await user.type(screen.getByPlaceholderText('70 12 34 56'), '70123456');
    await user.click(screen.getByRole('button', { name: /Envoyer le code de vérification/ }));

    expect(sendOTP).toHaveBeenCalledWith('+22670123456');
    expect(await screen.findByText(/envoyé sur WhatsApp/)).toBeTruthy();
    expect(screen.getByText(/part automatiquement par SMS/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /Recevoir le code par SMS/ }));

    expect(sendOTP).toHaveBeenLastCalledWith('+22670123456', 'sms');
    expect(await screen.findByText(/envoyé par SMS/)).toBeTruthy();
    expect(screen.queryByText(/part automatiquement par SMS/)).toBeNull();
  });

  it('says SMS when the first send already fell back', async () => {
    sendOTP.mockResolvedValueOnce({ success: true, channel: 'sms', phone: '+22670123456' });
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/forgot-password?method=phone']}>
        <ForgotPassword />
      </MemoryRouter>,
    );
    await user.type(screen.getByPlaceholderText('70 12 34 56'), '70123456');
    await user.click(screen.getByRole('button', { name: /Envoyer le code de vérification/ }));
    expect(await screen.findByText(/envoyé par SMS/)).toBeTruthy();
  });
});