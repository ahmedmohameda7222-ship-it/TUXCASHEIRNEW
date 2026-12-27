import { z } from 'zod';

/** Preserve valid v3 timestamp inputs without changing the exact string sent to storage.
 * v4 defaults to second precision and colon-delimited offsets; earlier clients also
 * sent minute precision or offsets without a colon. Invalid clock/offset dates remain rejected. */
export function adminIsoTimestamp(offset = false) {
  const seconds = z.iso.datetime({ offset });
  const minutes = z.iso.datetime({ offset, precision: -1 });
  return z.string().refine((value) => {
    const normalized = offset ? value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2') : value;
    return seconds.safeParse(normalized).success || minutes.safeParse(normalized).success;
  }, 'Invalid datetime');
}
