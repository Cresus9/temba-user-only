import { describe, it, expect } from 'vitest';
import {
  burkinaLocalDigits,
  burkinaPhoneValidationMessage,
  isBurkinaLocalNumber,
  orangePrefixWarning,
  burkinaOperatorFromPrefix,
} from '../burkinaMobileMoney';

describe('Burkina Faso local phone digits', () => {
  it('keeps an 8-digit local number', () => {
    expect(burkinaLocalDigits('70 12 34 56')).toBe('70123456');
    expect(isBurkinaLocalNumber('57284743')).toBe(true);
  });

  it('strips a pasted +226 prefix', () => {
    expect(burkinaLocalDigits('+226 71 34 31 50')).toBe('71343150');
    expect(burkinaLocalDigits('22671343150')).toBe('71343150');
  });

  it('rejects the 7-digit number from the 20 Dec payment failure', () => {
    expect(isBurkinaLocalNumber('5728743')).toBe(false);
    expect(burkinaPhoneValidationMessage('5728743', '+226')).toBe(
      'Un numéro burkinabè a 8 chiffres. Il en manque 1.',
    );
  });

  it('asks for missing or extra digits in French', () => {
    expect(burkinaPhoneValidationMessage('', '+226')).toBe('Entrez votre numéro.');
    expect(burkinaPhoneValidationMessage('70 12 34', '+226')).toMatch(/Il en manque 2/);
    expect(burkinaPhoneValidationMessage('701234567', '+226')).toMatch(/en trop/);
    expect(burkinaPhoneValidationMessage('70 12 34 56', '+226')).toBeNull();
  });

  it('does not apply the 8-digit rule to another country', () => {
    expect(burkinaPhoneValidationMessage('0612345678', '+33')).toBeNull();
  });
});

describe('Orange Money prefix warning', () => {
  it('treats 04–07, 54–57, 64–67 and 74–77 as Orange', () => {
    for (const prefix of ['04', '07', '54', '57', '64', '67', '74', '77']) {
      expect(burkinaOperatorFromPrefix(prefix)).toBe('orange');
      expect(orangePrefixWarning(`${prefix}123456`, '+226', 'orange')).toBeNull();
    }
  });

  it('warns on the Moov number from the 20 Dec dual-SIM failure', () => {
    const warning = orangePrefixWarning('71 34 31 50', '+226', 'orange');
    expect(warning).toMatch(/Moov Africa/);
    expect(warning).toMatch(/\*144\*4\*6/);
    expect(warning).toMatch(/porté chez Orange/);
  });

  it('warns on a Telecel prefix without blocking', () => {
    expect(orangePrefixWarning('78123456', '+226', 'orange')).toMatch(/Telecel/);
  });

  it('does not warn for Moov checkout or another country', () => {
    expect(orangePrefixWarning('71343150', '+226', 'moov')).toBeNull();
    expect(orangePrefixWarning('71343150', '+225', 'orange')).toBeNull();
  });

  it('waits until two local digits are typed', () => {
    expect(orangePrefixWarning('7', '+226', 'orange')).toBeNull();
  });
});
