import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CaretLeft, CaretRight } from '@phosphor-icons/react';

/** Same left edge as the home hero (max 1440 padding). The track itself runs to the screen edge. */
const ALIGN = 'pl-5 min-[1280px]:pl-16 min-[1440px]:pl-20';
const TITLE = 'w-full px-5 min-[1280px]:px-16 min-[1440px]:px-20';

export default function EventRail({
  title,
  subtitle,
  eyebrow,
  href,
  linkLabel = 'Tout voir',
  children,
  count,
  empty,
}: {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  href?: string;
  linkLabel?: string;
  children: ReactNode;
  count: number;
  empty?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setOverflow(el.scrollWidth > el.clientWidth + 8);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [count]);

  const arrow =
    'hidden h-10 w-10 place-items-center rounded-full border border-line bg-paper shadow-card md:grid hover:border-ink hover:shadow-card-hover';

  return (
    <section className="max-w-full min-w-0 pt-10 md:pt-12">
      <div className={`mb-5 flex items-end justify-between gap-4 ${TITLE}`}>
        <div className="min-w-0">
          {eyebrow ? (
            <p className="mb-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-ink-mute">
              <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" />
              {eyebrow}
            </p>
          ) : null}
          <h2 className="font-display text-[20px] font-bold tracking-tight text-ink md:text-[28px]">{title}</h2>
          {subtitle ? <p className="mt-1 text-[13px] text-ink-mute md:text-[14px]">{subtitle}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {href ? (
            <Link to={href} className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand transition-colors hover:text-brand-700 md:text-[14px]">
              {linkLabel} <ArrowRight size={15} weight="bold" />
            </Link>
          ) : null}
          {overflow && count > 0 && (
            <>
              <button type="button" aria-label="Précédents" onClick={() => scroller.current?.scrollBy({ left: -320, behavior: 'smooth' })} className={arrow}>
                <CaretLeft size={18} weight="bold" />
              </button>
              <button type="button" aria-label="Suivants" onClick={() => scroller.current?.scrollBy({ left: 320, behavior: 'smooth' })} className={arrow}>
                <CaretRight size={18} weight="bold" />
              </button>
            </>
          )}
        </div>
      </div>
      {count === 0 ? (
        <div className={TITLE}>{empty}</div>
      ) : (
        <div
          ref={scroller}
          className={`flex w-full min-w-0 max-w-full snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain pr-5 scroll-pl-5 min-[1280px]:scroll-pl-16 min-[1440px]:scroll-pl-20 ${ALIGN} [scrollbar-width:none] [touch-action:pan-x_pan-y] [&::-webkit-scrollbar]:hidden`}
        >
          {children}
        </div>
      )}
    </section>
  );
}
