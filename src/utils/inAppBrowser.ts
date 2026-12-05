/** Facebook and Instagram in-app browsers: the user agent has FBAN, FBAV, FB_IAB or Instagram. */
export function isMetaInAppBrowser(userAgent?: string | null): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /FBAN|FBAV|FB_IAB|Instagram/i.test(ua || '');
}
