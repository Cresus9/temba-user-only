import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import AuthMethodSwitch from '../AuthMethodSwitch';
import { type AuthMethod, initialAuthMethod, readUrlAuthMethod } from '../../../utils/authMethod';

function Harness({ start = 'phone' as AuthMethod }) {
  const [m, setM] = useState<AuthMethod>(start);
  return <AuthMethodSwitch value={m} onChange={setM} idPrefix="t" label="Méthode" />;
}

describe('AuthMethodSwitch', () => {
  beforeEach(() => localStorage.clear());

  it('shows both options with phone selected by default', () => {
    render(<Harness />);
    expect(screen.getByRole('tab', { name: 'Téléphone' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'E-mail' })).toHaveAttribute('aria-selected', 'false');
  });

  it('switches on click and remembers the choice', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('tab', { name: 'E-mail' }));
    expect(screen.getByRole('tab', { name: 'E-mail' })).toHaveAttribute('aria-selected', 'true');
    expect(localStorage.getItem('temba.authMethod')).toBe('email');
  });

  it('supports arrow keys', () => {
    render(<Harness />);
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Téléphone' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'E-mail' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'E-mail' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Téléphone' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('initialAuthMethod', () => {
  beforeEach(() => localStorage.clear());

  it('defaults to phone', () => {
    expect(initialAuthMethod('')).toBe('phone');
  });
  it('uses the remembered choice', () => {
    localStorage.setItem('temba.authMethod', 'email');
    expect(initialAuthMethod('')).toBe('email');
  });
  it('lets the URL param win and ignores junk', () => {
    localStorage.setItem('temba.authMethod', 'email');
    expect(initialAuthMethod('?method=phone')).toBe('phone');
    expect(readUrlAuthMethod('?method=sms')).toBeNull();
  });
});
