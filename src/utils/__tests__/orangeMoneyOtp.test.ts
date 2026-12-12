import { describe, it, expect } from 'vitest';
import {
  sanitizeOtp,
  extractOtp,
  isValidOtp,
  otpValidationMessage,
  orangeUssdCode,
  describeMobileMoneyError,
} from '../orangeMoneyOtp';

describe('Orange Money OTP input', () => {
  it('keeps only digits and at most 6', () => {
    expect(sanitizeOtp('123 456')).toBe('123456');
    expect(sanitizeOtp('12-34a56789')).toBe('123456');
    expect(sanitizeOtp('')).toBe('');
  });

  it('extracts the code from a pasted SMS', () => {
    expect(extractOtp('Votre code Orange Money est 482915. Ne le partagez pas.')).toBe('482915');
    expect(extractOtp('482 915')).toBe('482915');
    expect(extractOtp('4829151234')).toBe('482915');
  });

  it('accepts exactly 6 digits only', () => {
    expect(isValidOtp('123456')).toBe(true);
    expect(isValidOtp('12345')).toBe(false);
    expect(isValidOtp('1234567')).toBe(false);
    expect(isValidOtp('12 345')).toBe(false);
    expect(isValidOtp('')).toBe(false);
  });

  it('explains in French what is wrong', () => {
    expect(otpValidationMessage('')).toBe('Entrez le code à 6 chiffres reçu par SMS.');
    expect(otpValidationMessage('1234')).toBe('Le code doit avoir 6 chiffres : il en manque 2.');
    expect(otpValidationMessage('12345')).toBe('Le code doit avoir 6 chiffres : il en manque 1.');
    expect(otpValidationMessage('1234567')).toMatch(/plus de 6 chiffres/);
    expect(otpValidationMessage('123456')).toBeNull();
    expect(otpValidationMessage('123 456')).toBeNull();
  });

  it('builds the USSD code with the order amount in whole francs', () => {
    expect(orangeUssdCode(45000)).toBe('*144*4*6*45000#');
    expect(orangeUssdCode(1999.6)).toBe('*144*4*6*2000#');
    expect(orangeUssdCode(0)).toBe('*144*4*6*1#');
  });
});

describe('describeMobileMoneyError', () => {
  const ctx = { amount: 45000, provider: 'orange' };

  it('INVALID_OTP_CODE tells the buyer to check or regenerate the 6-digit code', () => {
    const e = describeMobileMoneyError({ code: 'INVALID_OTP_CODE', message: 'Le paiement n’a pas pu démarrer.' }, ctx);
    expect(e.kind).toBe('otp');
    expect(e.message).toContain('code à 6 chiffres');
    expect(e.message).toContain('*144*4*6*45000#');
  });

  it('an English OTP message from the server is still recognised', () => {
    const e = describeMobileMoneyError({ message: 'Pre-authorisation code length must be 6 digits' }, ctx);
    expect(e.kind).toBe('otp');
  });

  it('PRE_AUTH_REQUIRED asks for the code', () => {
    expect(describeMobileMoneyError({ code: 'PRE_AUTH_REQUIRED' }, ctx).kind).toBe('otp');
  });

  it('insufficient balance names the operator', () => {
    const o = describeMobileMoneyError({ code: 'INSUFFICIENT_BALANCE' }, ctx);
    expect(o.kind).toBe('balance');
    expect(o.message).toContain('Orange Money');
    expect(describeMobileMoneyError({ code: 'INSUFFICIENT_BALANCE' }, { amount: 1000, provider: 'moov' }).message).toContain('Moov Money');
  });

  it('keeps the French message the server sent for other codes', () => {
    const e = describeMobileMoneyError(
      { code: 'PROVIDER_TEMPORARILY_UNAVAILABLE', message: 'L’opérateur est momentanément indisponible. Réessayez dans quelques minutes.' },
      ctx,
    );
    expect(e.message).toContain('momentanément indisponible');
  });

  it('never shows raw English technical errors', () => {
    expect(describeMobileMoneyError({ message: 'Failed to create order' }, ctx).message).toMatch(/Vos informations sont conservées/);
    expect(describeMobileMoneyError({ message: 'HTTP 500: {...}' }, ctx).kind).toBe('generic');
    expect(describeMobileMoneyError({ message: 'Failed to fetch' }, ctx).kind).toBe('network');
  });

  it('never says Gratuit', () => {
    for (const code of ['INVALID_OTP_CODE', 'INSUFFICIENT_BALANCE', 'PAYMENT_IN_PROGRESS', 'X']) {
      expect(describeMobileMoneyError({ code }, ctx).message).not.toMatch(/gratuit/i);
    }
  });
});
