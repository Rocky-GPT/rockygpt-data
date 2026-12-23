import { calendarConcept } from '../../src/data-v2/calendar-concepts';

/**
 * @module pipeline/quality/calendar-terms
 * Compares tonight's academic calendar with the live one, term by term.
 *
 * Ramapo takes a term off its calendar pages once the next term has begun: on December 22, 2026
 * Fall 2026 left the page five days after Winter 2027 began, and the total of calendar dates fell
 * from 152 to 105. A check on the total stopped that publish (run 50965363809), although nothing was
 * lost that a student still needs. So a term may leave once it is over or a later term has begun.
 * A term that leaves before that, or a term that loses many of its dates, still stops the publish.
 */

interface CalendarTerm {
  name: string;
  times: number[];
  count: number;
}

function termsOf(payload: unknown): Map<string, CalendarTerm> {
  const terms = new Map<string, CalendarTerm>();
  for (const term of Array.isArray(payload) ? payload : []) {
    if (!term || typeof term !== 'object') continue;
    const { name, events } = term as { name?: unknown; events?: unknown };
    if (typeof name !== 'string' || !Array.isArray(events)) continue;
    const times: number[] = [];
    for (const event of events) {
      if (!event || typeof event !== 'object') continue;
      const { date, title, description, startsAt } = event as Record<string, unknown>;
      const iso = typeof startsAt === 'string' ? startsAt
        : typeof date === 'string' && typeof title === 'string'
          ? calendarConcept(name, { date, title, ...(typeof description === 'string' ? { description } : {}) }).startsAt
          : undefined;
      const time = iso ? Date.parse(iso) : NaN;
      if (Number.isFinite(time)) times.push(time);
    }
    terms.set(name.trim(), { name: name.trim(), times, count: events.length });
  }
  return terms;
}

/** The reasons tonight's calendar lost dates it should still hold; empty when it is fine. */
export function calendarTermLosses(
  previous: unknown,
  next: unknown,
  now: Date,
  minimumShare = 0.7,
): string[] {
  const before = termsOf(previous);
  const after = termsOf(next);
  const losses: string[] = [];
  for (const term of before.values()) {
    const kept = after.get(term.name);
    if (kept) {
      if (kept.count < term.count * minimumShare) {
        losses.push(`${term.name} lists ${kept.count} dates, down from ${term.count} (minimum share ${minimumShare}).`);
      }
      continue;
    }
    const first = term.times.length ? Math.min(...term.times) : NaN;
    const last = term.times.length ? Math.max(...term.times) : NaN;
    const over = last < now.getTime();
    const followed = [...after.values()].some((later) => {
      if (!later.times.length || !Number.isFinite(first)) return false;
      const begins = Math.min(...later.times);
      return begins > first && begins <= now.getTime();
    });
    if (!over && !followed) {
      losses.push(`${term.name} (${term.count} dates) is no longer listed, although it is not over and no later term has begun.`);
    }
  }
  return losses;
}
