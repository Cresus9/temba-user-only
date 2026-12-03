import { Clock } from '@phosphor-icons/react';
import { formatCurrency } from '../../utils/formatters';
import type { PromoView } from '../../utils/effectivePrice';

/**
 * What goes next to a real price when the server reports a live promo:
 * regular price struck through, "-30 %" badge, tier label, "jusqu'au 20 déc.".
 * Renders nothing without a promo, so it is safe to drop next to any price.
 */
export default function PromoExtras({
  promo,
  currency = 'XOF',
  compact = false,
  className = '',
}: {
  promo?: PromoView | null;
  currency?: string | null;
  compact?: boolean;
  className?: string;
}) {
  if (!promo) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 ${className}`}>
      <s className="text-[12.5px] font-medium text-ink-3" aria-label={`Prix habituel ${formatCurrency(promo.original, currency ?? 'XOF')}`}>
        {formatCurrency(promo.original, currency ?? 'XOF')}
      </s>
      <span className="inline-flex h-5 items-center rounded-md bg-accent px-1.5 text-[11.5px] font-bold text-ink">{promo.badge}</span>
      {!compact && (
        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-brand">
          {promo.tierLabel}
          {promo.endsLabel ? (
            <>
              <span aria-hidden="true" className="text-ink-4">·</span>
              <Clock size={12} weight="bold" aria-hidden="true" />
              <span className="font-medium text-ink-3">{promo.endsLabel}</span>
            </>
          ) : null}
        </span>
      )}
    </span>
  );
}
