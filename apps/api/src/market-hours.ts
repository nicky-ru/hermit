const marketClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

const utcDate = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day));
const dayMs = 86_400_000;

function observedDate(
  year: number,
  month: number,
  day: number,
  fridayOnSaturday = true,
) {
  const date = utcDate(year, month, day);
  const weekday = date.getUTCDay();
  const shift = weekday === 0 ? 1 : weekday === 6 && fridayOnSaturday ? -1 : 0;
  return date.getTime() + shift * dayMs;
}

function nthWeekday(year: number, month: number, weekday: number, nth: number) {
  const first = utcDate(year, month, 1);
  return (
    first.getTime() +
    (((weekday - first.getUTCDay() + 7) % 7) + 7 * (nth - 1)) * dayMs
  );
}

// Gregorian computus gives Easter Sunday. The exchange closes two days earlier.
function goodFriday(year: number) {
  const a = year % 19;
  const century = Math.floor(year / 100);
  const rest = year % 100;
  const correction = Math.floor(
    (century - Math.floor((century + 8) / 25) + 1) / 3,
  );
  const moon =
    (19 * a + century - Math.floor(century / 4) - correction + 15) % 30;
  const weekday =
    (32 + 2 * (century % 4) + 2 * Math.floor(rest / 4) - moon - (rest % 4)) % 7;
  const offset = Math.floor((a + 11 * moon + 22 * weekday) / 451);
  const easter = moon + weekday - 7 * offset + 114;
  return (
    utcDate(year, Math.floor(easter / 31), (easter % 31) + 1).getTime() -
    2 * dayMs
  );
}

export function isRegularMarketHours(now: Date) {
  const parts = Object.fromEntries(
    marketClock
      .formatToParts(now)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const { year = 0, month = 0, day = 0, hour = 0, minute = 0 } = parts;
  const date = utcDate(year, month, day);
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return false;

  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const memorialDay = utcDate(year, 5, 31);
  const holidays = [
    observedDate(year, 1, 1, false),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    goodFriday(year),
    memorialDay.getTime() - ((memorialDay.getUTCDay() + 6) % 7) * dayMs,
    observedDate(year, 6, 19),
    observedDate(year, 7, 4),
    nthWeekday(year, 9, 1, 1),
    thanksgiving,
    observedDate(year, 12, 25),
  ];
  const timestamp = date.getTime();
  if (holidays.includes(timestamp)) return false;
  const earlyClose =
    timestamp === thanksgiving + dayMs ||
    (month === 7 && day === 3) ||
    (month === 12 && day === 24);
  const minutes = hour * 60 + minute;
  return minutes >= 9 * 60 + 30 && minutes < (earlyClose ? 13 : 16) * 60;
}
