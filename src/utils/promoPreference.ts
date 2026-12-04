/** Promo-push consent: push on is enough; 'promotions_off' in types is the explicit opt-out. */
export const PROMOTIONS_OPT_OUT = 'promotions_off';

export function isPromotionsEnabled(types: string[] | null | undefined): boolean {
  return !(types || []).includes(PROMOTIONS_OPT_OUT);
}

/** Returns a copy of `types` with the opt-out token added or removed. Does not add the legacy 'promotions' opt-in flag. */
export function withPromotionsEnabled(types: string[] | null | undefined, enabled: boolean): string[] {
  const next = (types || []).filter((t) => t !== PROMOTIONS_OPT_OUT && t !== 'promotions');
  return enabled ? next : [...next, PROMOTIONS_OPT_OUT];
}
