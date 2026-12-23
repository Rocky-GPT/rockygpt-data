import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarTermLosses } from './calendar-terms';

const dated = (count: number, month: string) =>
  Array.from({ length: count }, (_, i) => ({ date: `${month} ${(i % 27) + 1}`, title: `Entry ${i}` }));

const fall = { name: 'Fall 2026', events: [...dated(40, 'Sep.'), ...dated(7, 'Dec.')] };
const winter = { name: 'Winter 2027', events: [{ date: 'Dec. 17', title: 'First Day of Winter Classes' }, ...dated(9, 'Jan.')] };
const spring = { name: 'Spring 2027', events: dated(40, 'Mar.') };

// December 22, 2026: Ramapo took Fall 2026 off its calendar page after Winter 2027 began on
// December 17, and the publish stopped on "calendar_dates dropped from 152 to 105".
const dec22 = new Date('2026-12-22T03:41:00Z');

test('a term may leave the calendar once a later term has begun', () => {
  assert.deepEqual(calendarTermLosses([fall, winter, spring], [winter, spring], dec22), []);
});

test('a term may leave the calendar once it is over', () => {
  assert.deepEqual(calendarTermLosses([fall, spring], [spring], new Date('2027-01-31T12:00:00Z')), []);
});

test('a term that is not over and not followed still stops the publish', () => {
  const losses = calendarTermLosses([fall, winter, spring], [fall, winter], dec22);
  assert.equal(losses.length, 1);
  assert.match(losses[0], /^Spring 2027 \(40 dates\) is no longer listed/);
});

test('the current term leaving before the next one begins still stops the publish', () => {
  const losses = calendarTermLosses([fall, winter, spring], [winter, spring], new Date('2026-11-01T12:00:00Z'));
  assert.equal(losses.length, 1);
  assert.match(losses[0], /^Fall 2026/);
});

test('a term that loses most of its dates still stops the publish', () => {
  const thin = { name: 'Spring 2027', events: dated(10, 'Mar.') };
  const losses = calendarTermLosses([winter, spring], [winter, thin], dec22);
  assert.deepEqual(losses, ['Spring 2027 lists 10 dates, down from 40 (minimum share 0.7).']);
});

test('dates already carrying a start time are read as they are', () => {
  const stamped = { name: 'Fall 2026', events: [{ date: 'Dec. 16', title: 'Last Day', startsAt: '2026-12-16T05:00:00.000Z' }] };
  assert.deepEqual(calendarTermLosses([stamped], [], dec22), []);
});
