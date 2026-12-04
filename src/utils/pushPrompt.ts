// Post-purchase web push prompt: when to offer it (pure, unit-tested).
// Conservative rules: signed-in buyers only (pushes target the Temba user id, so guests cannot receive them),
// only when the browser has never been asked, and at most once every 30 days after « Plus tard ».

export const PUSH_PROMPT_DISMISSED_KEY = 'temba_push_prompt_dismissed_at';
export const PUSH_PROMPT_SNOOZE_DAYS = 30;

export type PushPromptInput = {
  signedIn: boolean;
  supported: boolean;
  permission: 'default' | 'granted' | 'denied' | string | null;
  dismissedAt: string | null;
  now: Date;
};

export function shouldOfferPushPrompt(i: PushPromptInput): boolean {
  if (!i.signedIn || !i.supported) return false;
  if (i.permission !== 'default') return false;
  if (i.dismissedAt) {
    const t = Date.parse(i.dismissedAt);
    if (Number.isFinite(t) && i.now.getTime() - t < PUSH_PROMPT_SNOOZE_DAYS * 86_400_000) return false;
  }
  return true;
}

export function browserPushSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window && 'serviceWorker' in navigator;
}
