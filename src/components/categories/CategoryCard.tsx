import { Link } from 'react-router-dom';
import { ArrowRight, CalendarBlank, Confetti, FilmSlate, MusicNotes, Trophy } from '@phosphor-icons/react';
import { categoryPublicPath } from '../../data/categoryLandings';
import type { EventCategory } from '../../types/event';
import { categoryKind } from '../../utils/eventDisplay';

function IconFor({ name }: { name?: string }) {
  const kind = categoryKind(name);
  const props = { size: 22, weight: 'bold' as const };
  if (kind === 'concert') return <MusicNotes {...props} />;
  if (kind === 'cinema') return <FilmSlate {...props} />;
  if (kind === 'sport') return <Trophy {...props} />;
  if (kind === 'festival') return <Confetti {...props} />;
  return <CalendarBlank {...props} />;
}

export default function CategoryCard({ category }: { category: EventCategory }) {
  return (
    <Link
      to={categoryPublicPath(category)}
      className="group block rounded-2xl border border-line p-5 transition-colors hover:border-ink md:p-6"
    >
      <span className="grid h-11 w-11 place-items-center rounded-lg bg-brand/8 text-brand">
        <IconFor name={category.name} />
      </span>
      <h3 className="mt-4 font-display text-[20px] font-semibold leading-6 md:text-[22px]">{category.name}</h3>
      {category.description ? (
        <p className="mt-2 line-clamp-2 text-[15px] leading-6 text-ink-3">{category.description}</p>
      ) : null}
      {category.subcategories?.length ? (
        <p className="mt-2 text-[13px] text-ink-4">{category.subcategories.slice(0, 3).join(' · ')}</p>
      ) : null}
      <span className="mt-5 inline-flex items-center gap-1 text-[14px] font-semibold text-brand">
        Voir
        <ArrowRight size={15} weight="bold" className="transition-transform group-hover:translate-x-0.5" />
      </span>
    </Link>
  );
}
