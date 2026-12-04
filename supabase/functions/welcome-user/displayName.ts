// Pure helpers for the welcome copy (unit-tested in displayName_test.ts).
// A profile "name" is sometimes the sign-up email or phone number; never greet someone with those.

const EMAIL_LIKE = /@/;
const PHONE_LIKE = /^\+?[\d\s().-]{6,}$/;

function usableName(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!s || EMAIL_LIKE.test(s) || PHONE_LIKE.test(s)) return "";
  return s.slice(0, 60);
}

/** First usable human name, or "" (the copy then falls back to a plain « Bonjour »). */
export function welcomeDisplayName(profileName: unknown, metadataName: unknown): string {
  return usableName(profileName) || usableName(metadataName);
}

export function welcomeInAppMessage(name: string): string {
  const first = name.trim().split(/\s+/)[0] || "";
  const hello = first ? `Bonjour ${first},` : "Bonjour,";
  return `${hello} bienvenue sur Temba. Découvrez les prochains événements et réservez vos billets en quelques instants.`;
}
