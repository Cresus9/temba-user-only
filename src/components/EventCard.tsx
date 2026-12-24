import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Event } from '../types/event';
import { eventPublicPath } from '../utils/eventPath';
import { formatCalendarDate, formatEventTime } from '../utils/formatters';
import { useCardPrice } from './events/EventCardPrice';
import PromoExtras from './events/PromoExtras';
import { shortPlace } from '../utils/eventGeo';
import FlyerFrame from './events/FlyerFrame';

interface EventCardProps extends Event {
  className?: string;
  priority?: boolean;
}

const EventCard = memo(({
  id,
  title,
  date,
  time,
  location,
  image_url,
  price,
  currency = 'XOF',
  city,
  timezone,
  is_permanent,
  slug,
  ticket_types,
  className = '',
}: EventCardProps) => {
  const tz = timezone ?? 'Africa/Ouagadougou';
  const isPermanent = is_permanent === true;
  const dateLabel = isPermanent
    ? 'Toute l’année'
    : date
      ? `${formatCalendarDate(date, { weekday: 'short', day: 'numeric', month: 'short' }, tz)}${formatEventTime(time) ? ` · ${formatEventTime(time)}` : ''}`
      : 'Date à confirmer';
  const place = shortPlace(location, city).label;
  const priceInfo = useCardPrice({ id, price, currency, ticket_types });

  return (
    <Link
      to={eventPublicPath({ id, slug })}
      className={`group block ${className}`}
      aria-label={`Voir ${title}`}
    >
      <article>
        <FlyerFrame src={image_url} alt={title || ''} />
        <p className="mt-3 text-[13px] font-semibold text-brand">{dateLabel}</p>
        <h3 className="mt-0.5 line-clamp-2 font-display text-[17px] font-bold leading-snug tracking-[-0.015em] text-ink">
          {title}
        </h3>
        {place ? <p className="mt-0.5 truncate text-[14px] text-ink-3">{place}</p> : null}
        <p className={`mt-1.5 text-[14px] font-semibold tabular-nums ${priceInfo.tone === 'free' ? 'text-[#0B7A52]' : 'text-ink'}`}>
          {priceInfo.label}
        </p>
        {priceInfo.promo ? <PromoExtras promo={priceInfo.promo} currency={currency} compact className="mt-0.5" /> : null}
      </article>
    </Link>
  );
});

EventCard.displayName = 'EventCard';

export default EventCard;
