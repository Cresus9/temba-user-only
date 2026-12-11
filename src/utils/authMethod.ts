export type AuthMethod = 'phone' | 'email';

const STORAGE_KEY = 'temba.authMethod';

/** Last method the visitor chose on a login / sign-up / forgot-password page. */
export function readStoredAuthMethod(): AuthMethod | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'email' || v === 'phone' ? v : null;
  } catch {
    return null;
  }
}

export function storeAuthMethod(method: AuthMethod): void {
  try {
    localStorage.setItem(STORAGE_KEY, method);
  } catch {
    /* storage unavailable (private mode): the switch still works, it just is not remembered */
  }
}

/** Explicit choice from the URL (?method=email or ?method=phone), if any. */
export function readUrlAuthMethod(search: string): AuthMethod | null {
  const v = new URLSearchParams(search).get('method');
  return v === 'email' || v === 'phone' ? v : null;
}

/** Initial method: URL param, then last remembered choice, then phone. */
export function initialAuthMethod(search: string): AuthMethod {
  return readUrlAuthMethod(search) ?? readStoredAuthMethod() ?? 'phone';
}

export function authPanelProps(idPrefix: string, value: AuthMethod) {
  return {
    role: 'tabpanel' as const,
    id: `${idPrefix}-panel`,
    'aria-labelledby': `${idPrefix}-tab-${value}`,
  };
}
