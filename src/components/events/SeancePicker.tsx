import { Check, X } from '@phosphor-icons/react';
import { formatCalendarDate } from '../../utils/formatters';
import { dayNumber, monthShort, weekdayShort } from '../../utils/cinema';
import {
  formatShowtime,
  groupSlotsByDay,
  isSlotSoldOut,
  isSlotUnavailable,
  slotDay,
  type ScheduleSlot,
} from '../../utils/seanceSchedule';
import { useTx } from '../../context/TranslationContext';

const TZ = 'Africa/Ouagadougou';

function dayLabel(iso: string) {
  return formatCalendarDate(iso, { weekday: 'short', day: 'numeric', month: 'short' }, TZ);
}

function longDayLabel(iso: string) {
  return formatCalendarDate(iso, { weekday: 'long', day: 'numeric', month: 'long' }, TZ);
}

export default function SeancePicker({
  dates,
  now,
  today,
  selectedIds,
  activeDay,
  onActiveDay,
  onToggle,
  multi,
  readOnly,
  grouped,
  heading,
  readOnlyNote,
  hideChosenList,
}: {
  dates: ScheduleSlot[];
  now: Date | string;
  today: string;
  selectedIds: string[];
  activeDay: string;
  onActiveDay: (day: string) => void;
  onToggle: (id: string) => void;
  multi: boolean;
  readOnly: boolean;
  grouped: boolean;
  heading: string;
  readOnlyNote?: string;
  /** Per-date tiers: the date buttons alone select/unselect, so no Retirer rows or shared-quantity note. */
  hideChosenList?: boolean;
}) {
  const tx = useTx();
  const groups = groupSlotsByDay(dates);
  const selected = dates.filter((row) => selectedIds.includes(row.id));
  const daySlots = groups.find((group) => group.day === activeDay)?.slots ?? groups[0]?.slots ?? [];
  const selectedOnDay = (day: string) => selected.some((row) => slotDay(row) === day);

  const chipClass = (unavailable: boolean, on: boolean) => {
    if (unavailable) return 'cursor-not-allowed bg-surf text-ink-4';
    if (on) return 'bg-ink text-white';
    return 'bg-surf text-ink';
  };

  return (
    <div className="mt-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[13px] font-semibold text-ink-2">{heading}</p>
        {!readOnly && selectedIds.length > 0 ? (
          <p className="text-[12.5px] font-semibold text-brand">
            {tx(`${selectedIds.length} séance${selectedIds.length > 1 ? 's' : ''} choisie${selectedIds.length > 1 ? 's' : ''}`)}
          </p>
        ) : null}
      </div>

      {grouped ? (
        <>
          <div
            role="tablist"
            aria-label={tx("Jours de séance")}
            className="mt-2 flex w-full min-w-0 max-w-full gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {groups.map(({ day, slots }) => {
              const active = day === (activeDay || groups[0]?.day);
              const gone = slots.length > 0 && slots.every((row) => isSlotUnavailable(row, now));
              const marked = selectedOnDay(day);
              return (
                <button
                  key={day}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onActiveDay(day)}
                  className={`relative flex w-[62px] shrink-0 flex-col items-center rounded-[12px] border py-2 ${
                    active ? 'border-ink bg-ink text-white' : gone ? 'border-line bg-surf text-ink-4' : 'border-line bg-white text-ink'
                  }`}
                >
                  <span className={`text-[11.5px] font-medium ${active ? 'text-white/80' : 'text-ink-3'}`}>
                    {tx(day === today ? 'Auj.' : weekdayShort(day))}
                  </span>
                  <span className="font-mono text-[19px] font-semibold leading-tight">{dayNumber(day)}</span>
                  <span className={`text-[11px] ${active ? 'text-white/80' : 'text-ink-3'}`}>{monthShort(day)}</span>
                  {marked ? (
                    <span
                      className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${active ? 'bg-white' : 'bg-brand'}`}
                      aria-label={tx("Séance choisie ce jour")}
                    />
                  ) : null}
                </button>
              );
            })}
          </div>

          <p className="mt-3 text-[13px] font-semibold capitalize text-ink">{longDayLabel(activeDay || groups[0]?.day || '')}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {daySlots.map((row) => {
              const unavailable = isSlotUnavailable(row, now);
              const on = !readOnly && selectedIds.includes(row.id);
              return (
                <button
                  key={row.id}
                  type="button"
                  disabled={readOnly || unavailable}
                  aria-pressed={on}
                  onClick={() => onToggle(row.id)}
                  className={`min-w-[4.75rem] rounded-[10px] px-3 py-2 text-center text-[13px] font-semibold ${
                    readOnly && !unavailable ? 'bg-surf text-ink' : chipClass(unavailable, on)
                  }`}
                >
                  <span className="flex items-center justify-center gap-1">
                    {on ? (
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-white text-ink" aria-hidden>
                        <Check size={10} weight="bold" />
                      </span>
                    ) : null}
                    {formatShowtime(row.start_time)}
                  </span>
                  {isSlotSoldOut(row) ? <span className="mt-0.5 block text-[11px] font-medium">{tx("Complet")}</span> : null}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {dates.map((row) => {
            const unavailable = isSlotUnavailable(row, now);
            const on = !readOnly && selectedIds.includes(row.id);
            const time = formatShowtime(row.start_time);
            return (
              <button
                key={row.id}
                type="button"
                disabled={readOnly || unavailable}
                aria-pressed={on}
                onClick={() => onToggle(row.id)}
                className={`min-w-[7.5rem] rounded-[10px] px-2.5 py-2 text-center text-[12px] font-semibold ${
                  readOnly && !unavailable ? 'bg-surf text-ink' : chipClass(unavailable, on)
                }`}
              >
                <span className="flex items-center justify-center gap-1">
                  {on ? (
                    <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-white text-ink" aria-hidden>
                      <Check size={10} weight="bold" />
                    </span>
                  ) : null}
                  {dayLabel(slotDay(row))}
                </span>
                {time ? <span className={`mt-0.5 block text-[11px] font-medium ${on ? 'text-white/80' : 'text-ink-3'}`}>{time}</span> : null}
                {isSlotSoldOut(row) ? <span className="mt-0.5 block text-[11px] font-medium">{tx("Complet")}</span> : null}
              </button>
            );
          })}
        </div>
      )}

      {!readOnly && !hideChosenList && selected.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {selected.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => onToggle(row.id)}
                className="flex w-full items-center justify-between gap-2 rounded-[10px] bg-surf px-3 py-2 text-left text-[12.5px] font-semibold text-ink"
              >
                <span>
                  {dayLabel(slotDay(row))}
                  {row.start_time ? ` · ${formatShowtime(row.start_time)}` : ''}
                </span>
                <span className="inline-flex items-center gap-1 text-ink-3">
                  {tx("Retirer")} <X size={12} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {!readOnly && !hideChosenList && multi && selectedIds.length > 1 ? (
        <p className="mt-2 text-[12.5px] text-ink-3">{tx("Les quantités choisies s’appliquent à chaque séance.")}</p>
      ) : null}
      {readOnly ? (
        <p className="mt-2 text-[12.5px] text-ink-3">{tx(readOnlyNote || 'Horaires à titre indicatif.')}</p>
      ) : grouped && multi ? (
        <p className="mt-2 text-[12.5px] text-ink-3">{tx("Choisissez un jour, puis une ou plusieurs heures. Vous pouvez aussi changer de jour.")}</p>
      ) : null}
    </div>
  );
}
