/**
 * Per-date ticket tiers.
 *
 * `ticket_types.event_date_id` optionally scopes a tier to one event date.
 * NULL (or missing, before the migration) means the tier is valid on every date,
 * which keeps every existing event exactly as before.
 */
export interface DateScopedTier {
  id: string;
  event_date_id?: string | null;
}

/** True when the tier can be sold for this event date. */
export function tierAppliesToDate(tier: DateScopedTier, dateId: string | null | undefined): boolean {
  if (!tier.event_date_id) return true;
  return !!dateId && tier.event_date_id === dateId;
}

/** Tiers visible for one selected date. */
export function tiersForDate<T extends DateScopedTier>(tiers: T[], dateId: string | null | undefined): T[] {
  return tiers.filter((tier) => tierAppliesToDate(tier, dateId));
}

/** True when at least one tier is scoped to a date (otherwise nothing changes). */
export function hasDateScopedTiers(tiers: DateScopedTier[]): boolean {
  return tiers.some((tier) => !!tier.event_date_id);
}

/**
 * Several dates chosen at once on an event that has date-scoped tiers: the same
 * quantities can no longer apply to every date, so each date gets its own list.
 */
export function needsPerDateLists(tiers: DateScopedTier[], selectedDateIds: string[]): boolean {
  return selectedDateIds.length > 1 && hasDateScopedTiers(tiers);
}

/** Drop quantities of tiers that are not sold on any of the selected dates. */
export function dropIncompatibleQty<T extends DateScopedTier>(
  qty: Record<string, number>,
  tiers: T[],
  selectedDateIds: string[],
): Record<string, number> {
  const byId = new Map(tiers.map((tier) => [tier.id, tier]));
  let changed = false;
  const next: Record<string, number> = {};
  for (const [id, quantity] of Object.entries(qty)) {
    const tier = byId.get(id);
    const ok = !tier || !tier.event_date_id || selectedDateIds.includes(tier.event_date_id);
    if (ok) next[id] = quantity;
    else changed = true;
  }
  return changed ? next : qty;
}
