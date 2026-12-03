import { Link } from 'react-router-dom';
import type { Event } from '../../types/event';
import { eventPublicPath } from '../../utils/eventPath';
import { eventPricePresentation } from '../../utils/labels';
import { placeLabel, whenLabel, type ScheduleSpan, spanFor } from '../../utils/eventDisplay';
import FlyerFrame from './FlyerFrame';

/**
 * Event card in the /categories catalog look: paper, rounded-xl2, border, shadow.
 * No glass, no gradient blobs, no "Gratuit" label.
 */
export default function CatalogEventCard({
  event,
  span,
  eager = false,
  variant = 'rail',
}: {
  event: Event;
  span?: ScheduleSpan;
  eager?: boolean;
  variant?: 'rail' | 'grid' | 'compact';
}) {
  const schedule = span ?? spanFor(event);
  const price = eventPricePresentation(event);
  const when = whenLabel(event, schedule);
  const place = placeLabel(event);
  const amount = price.label.replace(/\s·\svente pas encore ouverte$/i, '');
  const saleSoon = /vente pas encore ouverte/i.test(price.label);

  if (variant === 'compact') {
    return (
      <Link
        to={eventPublicPath(event)}
        className="flex min-w-0 items-center gap-3 border-t border-line py-3 first:border-t-0 first:pt-0"
      >
        <div className="w-14 shrink-0 overflow-hidden rounded-lg border border-line">
          <FlyerFrame src={event.image_url} alt="" sizes="56px" ratio="16/10" className="!rounded-none" />
        </div>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-semibold text-brand">{when}</span>
          <span className="mt-0.5 block truncate font-display text-[15px] font-bold tracking-tight text-ink">{event.title}</span>
          {place ? <span className="mt-0.5 block truncate text-[12px] text-ink-mute">{place}</span> : null}
        </span>
        <span className="shrink-0 text-right text-[13px] font-semibold text-ink">
          <span className="block">{amount}</span>
          {saleSoon ? <span className="mt-0.5 block text-[11px] font-medium text-ink-mute">Vente pas encore ouverte</span> : null}
        </span>
      </Link>
    );
  }

  const grid = variant === 'grid';
  return (
    <Link
      to={eventPublicPath(event)}
      className={grid ? 'block min-w-0' : 'block w-[200px] min-w-[200px] max-w-[200px] shrink-0 snap-start min-[768px]:w-[230px] min-[768px]:min-w-[230px] min-[768px]:max-w-[230px] min-[1280px]:w-[248px] min-[1280px]:min-w-[248px] min-[1280px]:max-w-[248px]'}
      aria-label={`Voir ${event.title}`}
    >
      <article className="flex h-full flex-col overflow-hidden rounded-xl2 border border-line bg-paper shadow-card transition-colors duration-200 hover:border-brand/40 hover:shadow-card-hover">
        <div className="overflow-hidden bg-cream">
          <FlyerFrame
            src={event.image_url}
            alt={event.title || ''}
            ratio="16/10"
            eager={eager}
            className="!rounded-none"
            sizes={grid ? '(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw' : '248px'}
          />
        </div>
        <div className="flex flex-1 flex-col p-3.5">
          <p className="truncate text-[12px] font-semibold text-brand">{when}</p>
          <h3 className="mt-1 line-clamp-2 font-display text-[15px] font-bold leading-snug tracking-tight text-ink">
            {event.title}
          </h3>
          {place ? <p className="mt-1 truncate text-[12px] leading-relaxed text-ink-mute">{place}</p> : null}
          <p className="mt-auto pt-2 text-[14px] font-semibold tabular-nums text-ink">{amount}</p>
          {saleSoon ? <p className="mt-0.5 text-[12px] font-medium text-ink-mute">Vente pas encore ouverte</p> : null}
        </div>
      </article>
    </Link>
  );
}
