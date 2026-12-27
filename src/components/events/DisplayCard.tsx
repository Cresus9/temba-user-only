import { Link } from 'react-router-dom';
import type { Event } from '../../types/event';
import { eventPublicPath } from '../../utils/eventPath';
import { cardWhenLabel, eventBadges, placeLabel, whenLabel, type EventBadge, type ScheduleSpan, spanFor } from '../../utils/eventDisplay';
import { ATTRACTION_TYPE_LABELS } from '../../services/permanentVenueService';
import FlyerFrame from './FlyerFrame';
import PromoExtras from './PromoExtras';
import { useCardPrice } from './EventCardPrice';
import { useTx } from '../../context/TranslationContext';

function Badge({ badge }: { badge: EventBadge }) {
  const tx = useTx();
  const cls = badge.kind === 'featured'
    ? 'bg-[#F6B84A] text-ink'
    : badge.kind === 'dates'
      ? 'bg-[rgba(3,6,30,0.72)] text-white'
      : badge.kind === 'past'
        ? 'bg-[#5E6178] text-white'
        : badge.kind === 'free'
          ? 'bg-[#0B7A52] text-white'
          : 'bg-white text-ink';
  return (
    <span className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-semibold shadow-sm ${cls}`}>
      {badge.kind === 'live' ? <i className="h-1.5 w-1.5 rounded-full bg-[#16A34A] shadow-[0_0_0_3px_rgba(22,163,74,0.22)]" /> : null}
      {tx(badge.label)}
    </span>
  );
}

export default function DisplayCard({
  event,
  span,
  width,
  eager = false,
  variant = 'rail',
}: {
  event: Event;
  span?: ScheduleSpan;
  width?: number;
  eager?: boolean;
  variant?: 'rail' | 'compact' | 'attraction' | 'grid';
}) {
  const tx = useTx();
  const schedule = span ?? spanFor(event);
  const badges = eventBadges(event, schedule);
  const price = useCardPrice(event);
  const when = whenLabel(event, schedule);
  const place = placeLabel(event);

  if (variant === 'compact') {
    return (
      <Link to={eventPublicPath(event)} className="flex min-w-0 items-center gap-3 border-t border-line py-3">
        <div className="w-[52px] shrink-0">
          <FlyerFrame src={event.image_url} alt="" sizes="52px" past={badges.some((badge) => badge.kind === 'past')} />
        </div>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-[12.5px] font-semibold ${badges.some((b) => b.kind === 'live') ? 'text-[#0B7A52]' : 'text-brand'}`}>{tx(when)}</span>
          <span className="mt-0.5 block truncate font-display text-[15px] font-bold">{event.title}</span>
          <span className="mt-0.5 block truncate text-[13px] text-ink-3">{tx(place)}</span>
        </span>
        <span className={`shrink-0 text-right text-[14px] font-semibold ${price.tone === 'free' ? 'text-[#0B7A52]' : ''}`}>
          <span className="block">{tx(price.label.replace(/\s·\svente pas encore ouverte$/i, ''))}</span>
          {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} compact className="justify-end" /> : null}
          {/vente pas encore ouverte/i.test(price.label) ? <span className="mt-0.5 block text-[12px] font-medium text-ink-3">{tx("Vente pas encore ouverte")}</span> : null}
        </span>
      </Link>
    );
  }

  const attraction = variant === 'attraction';
  const live = badges.some((badge) => badge.kind === 'live');
  // Running cards say it once, in the green line under the poster; the poster keeps at most the "N dates" badge.
  const posterBadges = badges.filter((badge) => badge.kind !== 'live');
  const cardWhen = attraction ? '' : cardWhenLabel(event, schedule);
  const typeLabel = event.attraction_type ? ATTRACTION_TYPE_LABELS[event.attraction_type] : '';

  return (
    <Link
      to={eventPublicPath(event)}
      className={attraction || variant === 'grid'
        ? 'block w-full min-w-0'
        : width === 236
          ? 'block w-[150px] min-w-[150px] max-w-[150px] shrink-0 snap-start min-[1280px]:w-[214px] min-[1280px]:min-w-[214px] min-[1280px]:max-w-[214px] min-[1440px]:w-[236px] min-[1440px]:min-w-[236px] min-[1440px]:max-w-[236px]'
          : 'block w-[200px] min-w-[200px] max-w-[200px] shrink-0 snap-start min-[1280px]:w-[262px] min-[1280px]:min-w-[262px] min-[1280px]:max-w-[262px] min-[1440px]:w-[290px] min-[1440px]:min-w-[290px] min-[1440px]:max-w-[290px]'}
    >
      <div className="relative">
        <FlyerFrame
          src={event.image_url}
          alt={event.title}
          ratio={attraction ? '2/1' : '4/5'}
          fit={attraction ? 'contain' : 'cover'}
          eager={eager}
          past={badges.some((badge) => badge.kind === 'past')}
        />
        {(posterBadges.length > 0 || (attraction && typeLabel)) && (
          <div className="absolute left-2 top-2 flex flex-wrap gap-1.5">
            {posterBadges.map((badge) => <Badge key={badge.kind} badge={badge} />)}
            {attraction && typeLabel ? <Badge badge={{ kind: 'permanent', label: typeLabel }} /> : null}
          </div>
        )}
      </div>
      <p className={`mt-3 text-[13px] font-semibold ${live ? 'text-[#0B7A52]' : 'truncate text-brand'}`}>
        {attraction ? tx(`${typeLabel || 'Lieu'} · ouvert tous les jours`) : tx(cardWhen)}
      </p>
      <p className="mt-1 line-clamp-2 font-display text-[16.5px] font-bold leading-snug tracking-[-0.015em]">{event.title}</p>
      <p className="mt-1 truncate text-[13.5px] text-ink-3">{tx(place)}</p>
      <p className={`mt-1.5 text-[14px] font-semibold ${price.tone === 'free' ? 'text-[#0B7A52]' : 'text-ink'}`}>
        {tx(price.label.replace(/\s·\svente pas encore ouverte$/i, ''))}
      </p>
      {price.promo ? <PromoExtras promo={price.promo} currency={event.currency} className="mt-0.5" /> : null}
      {/vente pas encore ouverte/i.test(price.label) ? (
        <p className="mt-0.5 text-[13px] font-medium text-ink-3">{tx("Vente pas encore ouverte")}</p>
      ) : null}
    </Link>
  );
}
