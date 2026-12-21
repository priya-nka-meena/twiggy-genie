const OPEN_HOURS_REGEX = /^([01][0-9]|2[0-3]):([0-5][0-9])-([01][0-9]|2[0-3]):([0-5][0-9])$/;

const kolkataFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

export interface ParsedOpenHours {
  openMinutes: number;
  closeMinutes: number;
}

export function parseOpenHours(openHours: string): ParsedOpenHours {
  const match = OPEN_HOURS_REGEX.exec(openHours);
  if (!match) {
    throw new Error(`Invalid open_hours format: ${openHours}`);
  }
  const openHour = Number(match[1]);
  const openMin = Number(match[2]);
  const closeHour = Number(match[3]);
  const closeMin = Number(match[4]);

  return {
    openMinutes: openHour * 60 + openMin,
    closeMinutes: closeHour * 60 + closeMin
  };
}

export function getMinutesInKolkata(now: Date = new Date()): number {
  const parts = kolkataFormatter.formatToParts(now);
  const hourStr = parts.find((p) => p.type === 'hour')?.value;
  const minuteStr = parts.find((p) => p.type === 'minute')?.value;

  if (hourStr === undefined || minuteStr === undefined) {
    throw new Error('Failed to extract Asia/Kolkata time parts');
  }

  const rawHour = Number(hourStr);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(minuteStr);

  return hour * 60 + minute;
}

/**
 * Half-open interval [open, close) in Asia/Kolkata:
 * - Inclusive at the exact opening minute (e.g. 10:00 is open for 10:00-23:00).
 * - Exclusive at the exact closing minute (e.g. 23:00 is closed for 10:00-23:00; 02:00 is closed for 18:00-02:00).
 * - Overnight windows (close < open, e.g. 18:00-02:00) are open when now >= open || now < close.
 */
export function isWithinOpenHours(openHours: string, now: Date = new Date()): boolean {
  const { openMinutes, closeMinutes } = parseOpenHours(openHours);
  const nowMinutes = getMinutesInKolkata(now);

  if (openMinutes === closeMinutes) {
    return false;
  }
  if (openMinutes < closeMinutes) {
    return nowMinutes >= openMinutes && nowMinutes < closeMinutes;
  }
  return nowMinutes >= openMinutes || nowMinutes < closeMinutes;
}

export function isRestaurantCurrentlyOpen(
  isOpenFlag: boolean,
  openHours: string,
  now: Date = new Date()
): boolean {
  return isOpenFlag && isWithinOpenHours(openHours, now);
}
