import { describe, it, expect } from 'vitest';
import {
  sanitizeOtp,
  extractOtp,
  otpFromUserInput,
  isOtpDigitKey,
  isValidOtp,
  otpValidationMessage,
  orangeUssdCode,
  describeMobileMoneyError,
  failedPaymentDisplayMessage,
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

  it('extracts the OTP from a full ~94-character Orange Money SMS', () => {
    const sms =
      'Orange Money: votre code de paiement est 482915. Valable 10 min. Ne le communiquez a personne.';
    expect(sms.length).toBeGreaterThanOrEqual(90);
    expect(extractOtp(sms)).toBe('482915');
    expect(otpFromUserInput(sms)).toBe('482915');
    expect(extractOtp(sms).length).toBe(6);
  });

  it('prefers the OTP after « code » when the SMS also contains a 6-digit amount', () => {
    expect(extractOtp('Paiement de 100000 FCFA. Votre code Orange Money est 482915.')).toBe('482915');
  });

  it('falls back to the first 6 digits when no standalone 6-digit token is found', () => {
    expect(extractOtp('code 12-34-56-78')).toBe('123456');
    expect(otpFromUserInput('48 29-1a5')).toBe('482915');
  });

  it('never leaves letters or symbols in the OTP field', () => {
    expect(otpFromUserInput('12ab34')).toBe('1234');
    expect(otpFromUserInput('abcdef')).toBe('');
    expect(otpFromUserInput('12#34!')).toBe('1234');
    expect(otpFromUserInput('482915')).toMatch(/^\d{6}$/);
    expect(isOtpDigitKey('5')).toBe(true);
    expect(isOtpDigitKey('a')).toBe(false);
    expect(isOtpDigitKey('#')).toBe(false);
    expect(isOtpDigitKey('Backspace')).toBe(true);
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

describe('English pawaPay errors never reach the buyer', () => {
  const ctx = { amount: 1000, provider: 'orange' };

  it('PAYER_NOT_FOUND with raw « Payer not found » shows French', () => {
    const e = describeMobileMoneyError({ code: 'PAYER_NOT_FOUND', message: 'Payer not found' }, ctx);
    expect(e.kind).toBe('phone');
    expect(e.message).not.toMatch(/payer not found/i);
    expect(e.message).toContain('Vérifiez votre numéro Orange Money');
  });

  it('an uncoded English provider message falls back to French', () => {
    expect(describeMobileMoneyError({ message: 'Payer not found' }, ctx).message).toMatch(/Vos informations sont conservées/);
    expect(describeMobileMoneyError({ code: 'OTHER_CODE', message: 'Provider declined the request' }, ctx).message).toMatch(/Vos informations sont conservées/);
  });

  it('keeps French server messages', () => {
    const fr = 'Cet opérateur n’est pas disponible pour ce paiement.';
    expect(describeMobileMoneyError({ code: 'INVALID_PROVIDER', message: fr }, ctx).message).toBe(fr);
    expect(describeMobileMoneyError({ code: 'PAYER_NOT_FOUND', message: 'Ce numéro n’a pas de compte chez cet opérateur.' }, ctx).message).toContain('pas de compte');
  });

  it('PAYMENT_NOT_APPROVED with the OTP text is explained as a bad code', () => {
    const e = describeMobileMoneyError({ code: 'PAYMENT_NOT_APPROVED', message: 'User provided OTP does not exist.' }, ctx);
    expect(e.message).not.toMatch(/does not exist/i);
    expect(e.message).toMatch(/code/);
  });
});

describe('failedPaymentDisplayMessage', () => {
  it('shows the French reason returned by verify-pawapay-payment', () => {
    const reason = 'Ce code Orange Money est invalide ou expiré. Générez un nouveau code et réessayez.';
    expect(failedPaymentDisplayMessage(reason, 'PAYMENT_NOT_APPROVED')).toBe(reason);
  });

  it('replaces the old generic message using the failure code', () => {
    expect(failedPaymentDisplayMessage('Le paiement a échoué.', 'INVALID_OTP_CODE')).toContain('invalide ou expiré');
    expect(failedPaymentDisplayMessage('Paiement échoué', 'INSUFFICIENT_BALANCE')).toContain('Solde insuffisant');
  });

  it('never shows raw English or an empty message', () => {
    expect(failedPaymentDisplayMessage('Payment failed', null)).toMatch(/n’a pas abouti/);
    expect(failedPaymentDisplayMessage('User provided OTP does not exist.', null)).toMatch(/n’a pas abouti/);
    expect(failedPaymentDisplayMessage(undefined, undefined)).toMatch(/n’a pas abouti/);
  });
});
