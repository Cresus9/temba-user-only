import { describe, expect, it } from 'vitest';
import { ouagaInstant } from '../eventDisplay';
import {
  firstOpenSlot,
  formatShowtime,
  formatShowtimeList,
  groupSlotsByDay,
  hasMultipleShowtimes,
  isSlotPast,
  upcomingSlots,
  type ScheduleSlot,
} from '../seanceSchedule';

function slot(partial: Partial<ScheduleSlot> & { id: string; date: string; start_time: string }): ScheduleSlot {
  return { end_time: null, ...partial };
}

const cinemaDay = (day: string): ScheduleSlot[] => [
  slot({ id: `${day}-1830`, date: day, start_time: '18:30', end_time: '20:30' }),
  slot({ id: `${day}-2030`, date: day, start_time: '20:30', end_time: '22:30' }),
  slot({ id: `${day}-2230`, date: day, start_time: '22:30', end_time: '00:30' }),
];

describe('seanceSchedule', () => {
  it('formats showtimes as 18h30, never with new Date("YYYY-MM-DD")', () => {
    expect(formatShowtime('18:30:00')).toBe('18h30');
    expect(formatShowtime('20:30')).toBe('20h30');
    expect(formatShowtime('22:00')).toBe('22h00');
    expect(formatShowtime('01:00')).toBe('1h00');
  });

  it('hides a day from 04:00 local the next morning', () => {
    const row = slot({ id: 'a', date: '2026-12-20', start_time: '18:30', end_time: '20:30' });
    expect(isSlotPast(row, ouagaInstant('2026-12-21', 3, 59))).toBe(false);
    expect(isSlotPast(row, ouagaInstant('2026-12-21', 4, 0))).toBe(true);
    expect(upcomingSlots([row], ouagaInstant('2026-12-21', 4, 0))).toEqual([]);
  });

  it('applies the 04:00 cutoff in the event timezone (America/New_York)', () => {
    const row = slot({ id: 'ny', date: '2026-12-20', start_time: '20:00' });
    expect(isSlotPast(row, new Date('2026-12-21T08:59:00Z'), 'America/New_York')).toBe(false);
    expect(isSlotPast(row, new Date('2026-12-21T09:00:00Z'), 'America/New_York')).toBe(true);
    const summer = slot({ id: 'nys', date: '2026-07-10', start_time: '20:00' });
    expect(isSlotPast(summer, new Date('2026-07-11T07:59:00Z'), 'America/New_York')).toBe(false);
    expect(isSlotPast(summer, new Date('2026-07-11T08:00:00Z'), 'America/New_York')).toBe(true);
  });

  it('treats a COMPLETED day as past', () => {
    const row = slot({ id: 'c', date: '2026-12-27', start_time: '16:00', status: 'COMPLETED' });
    expect(isSlotPast(row, ouagaInstant('2026-12-27', 18, 0))).toBe(true);
  });

  it('groups cinema séances by day and detects multi-showtime days', () => {
    const rows = [...cinemaDay('2026-12-21'), ...cinemaDay('2026-12-22')];
    expect(hasMultipleShowtimes(rows)).toBe(true);
    expect(groupSlotsByDay(rows).map((group) => group.day)).toEqual(['2026-12-21', '2026-12-22']);
    expect(groupSlotsByDay(rows)[0].slots.map((row) => row.start_time)).toEqual(['18:30', '20:30', '22:30']);
    expect(formatShowtimeList(rows)).toBe('18h30, 20h30 et 22h30');
  });

  it('keeps a 2-day festival with one slot per day ungrouped', () => {
    const rows = [
      slot({ id: 'd1', date: '2026-12-24', start_time: '16:00' }),
      slot({ id: 'd2', date: '2026-12-25', start_time: '16:00' }),
    ];
    expect(hasMultipleShowtimes(rows)).toBe(false);
  });

  it('picks the first still-open séance', () => {
    const rows = [
      slot({ id: 'past', date: '2026-12-18', start_time: '18:30', end_time: '20:30' }),
      slot({ id: 'sold', date: '2026-12-21', start_time: '18:30', status: 'sold_out' }),
      slot({ id: 'open', date: '2026-12-21', start_time: '20:30' }),
    ];
    expect(firstOpenSlot(rows, ouagaInstant('2026-12-21', 12, 0))?.id).toBe('open');
  });
});
