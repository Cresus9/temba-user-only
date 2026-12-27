import { useEventFromPrices } from '../../hooks/useEventFromPrices';
import { eventPricePresentation } from '../../utils/labels';
import { applyFromPriceToCard, withFromPrefix, detailHeroPromo, fromPricePromoView, type CardPrice } from '../../utils/eventFromPrices';
import PromoExtras from './PromoExtras';
import { formatCurrency } from '../../utils/formatters';
import { showPriceLine } from '../../utils/artistPage';
import type { CatalogShow } from '../../services/laCatalog';
import type { PromoView } from '../../utils/effectivePrice';
import { useTx } from '../../context/TranslationContext';

type PriceEvent = Parameters<typeof eventPricePresentation>[0] & { id?: string; currency?: string | null };

/** Card price with the live from-price and promo, exactly as the mobile app computes it. */
export function useCardPrice(event: PriceEvent): CardPrice & ReturnType<typeof eventPricePresentation> {
  const map = useEventFromPrices();
  const base = eventPricePresentation(event);
  const row = event.id ? map.get(event.id) : undefined;
  return withFromPrefix(applyFromPriceToCard(base, row, event.currency)) as CardPrice & ReturnType<typeof eventPricePresentation>;
}

/** Home "À la une" hero card price: "Dès 1 000 F CFA" then struck "3 000 F CFA" and the gold "-66 %" badge. */
export function FeaturedHeroPrice({ event }: { event: PriceEvent }) {
  const tx = useTx();
  const price = useCardPrice(event);
  return (
    <span className="mt-auto block pt-1 md:pt-2">
      <span className="block text-[14px] font-semibold">{tx(price.label.replace(/\s·\svente pas encore ouverte$/i, ''))}</span>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-0.5" /> : null}
      {/vente pas encore ouverte/i.test(price.label) ? (
        <span className="mt-0.5 block text-[12px] font-medium text-ink-3">{tx("Vente pas encore ouverte")}</span>
      ) : null}
    </span>
  );
}

/**
 * Event page hero price: "Dès <promo price>" with the struck regular price and gold "-XX %"
 * while a promo is live and tickets are on sale; otherwise the usual heroPriceLine().
 */
export function DetailHeroPrice({ event, mode, fallback }: { event: PriceEvent; mode: string; fallback: string }) {
  const tx = useTx();
  const map = useEventFromPrices();
  const hit = detailHeroPromo(event, mode, map);
  if (!hit) return <>{tx(fallback)}</>;
  return (
    <>
      {tx(hit.label)}
      <span className="mt-1 block">
        <PromoExtras promo={hit.promo} currency={event.currency} compact />
      </span>
    </>
  );
}

/** Organizer profile event tile price, with the live promo when there is one. */
export function OrganizerEventPrice({ event }: { event: PriceEvent }) {
  const tx = useTx();
  const price = useCardPrice(event);
  return (
    <span className="block text-right text-[12px] font-bold text-brand">
      <span className="block">{tx(price.tone === 'unpriced' ? 'Prix bientôt disponible' : price.label)}</span>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-0.5 justify-end" /> : null}
    </span>
  );
}

/** Login page "Prochainement" card price. */
export function LoginNextPrice({ event }: { event: PriceEvent }) {
  const tx = useTx();
  const price = useCardPrice(event);
  return (
    <>
      {tx(price.label)}
      {price.promo ? <> <PromoExtras promo={price.promo} currency={event.currency} compact /></> : null}
    </>
  );
}

/**
 * Artist / venue catalog price line (showPriceLine) with the live promo attached,
 * so artist pages match the listing cards and the mobile app.
 */
export function useShowPriceLine(show: Pick<CatalogShow, 'event'>): { label: string; soon: boolean; promo?: PromoView } {
  const map = useEventFromPrices();
  const base = showPriceLine(show);
  if (base.soon) return base;
  const row = map.get(show.event.id);
  const promo = fromPricePromoView(row);
  if (!row || !promo) return base;
  const hadFrom = /^Dès\s/.test(base.label);
  const amount = formatCurrency(row.from_price, show.event.currency || 'XOF');
  return { label: hadFrom ? `Dès ${amount}` : amount, soon: false, promo };
}

/** Artists directory row price. */
export function ArtistDirectoryPrice({ event }: { event: PriceEvent }) {
  const tx = useTx();
  const price = useCardPrice(event);
  const soon = /vente pas encore ouverte/i.test(price.label);
  return (
    <>
      <div className="mt-2 text-[15px] font-semibold">{tx(price.label.replace(/\s·\svente pas encore ouverte$/i, ''))}</div>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-0.5" /> : null}
      {soon ? <div className="text-[13px] font-medium text-ink-3">{tx("Vente pas encore ouverte")}</div> : null}
    </>
  );
}

/** Venue profile "next show" price. */
export function VenueNextPrice({ event }: { event: PriceEvent }) {
  const tx = useTx();
  const price = useCardPrice(event);
  return (
    <>
      <span className="mt-2 block text-[15px] font-semibold">{tx(price.label.replace(/\s·\svente pas encore ouverte$/i, ''))}</span>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="mt-0.5" /> : null}
      {/vente pas encore ouverte/i.test(price.label) ? <span className="block text-[13px] font-medium text-ink-3">{tx("Vente pas encore ouverte")}</span> : null}
    </>
  );
}
