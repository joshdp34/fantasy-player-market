/**
 * D33 item 2: a basketball scoring week runs Monday through Sunday in
 * America/Chicago, and a game belongs to the week of its tip-off. Week 1
 * starts on the schedule's `weekOneStartsOn` Monday.
 */
const chicago = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Chicago calendar date of an instant, as YYYY-MM-DD. */
export function chicagoDate(instant: string | number): string {
  const time = typeof instant === 'number' ? instant : Date.parse(instant);
  if (!Number.isFinite(time)) throw new RangeError('Invalid instant');
  return chicago.format(time);
}

function dayNumber(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError('Use a YYYY-MM-DD date');
  const value = Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!);
  if (new Date(value).toISOString().slice(0, 10) !== date)
    throw new RangeError('Invalid calendar date');
  return value / 86_400_000;
}

/** Whether a YYYY-MM-DD date is a Monday. */
export function isMonday(date: string): boolean {
  try {
    // Day 0 of the Unix epoch, January 1, 1970, was a Thursday.
    return (((dayNumber(date) + 3) % 7) + 7) % 7 === 0;
  } catch {
    return false;
  }
}

/** The scoring week of a tip-off. Tip-offs before week 1 return zero or less. */
export function scoringWeek(tipoff: string | number, weekOneStartsOn: string) {
  const days = dayNumber(chicagoDate(tipoff)) - dayNumber(weekOneStartsOn);
  return Math.floor(days / 7) + 1;
}
