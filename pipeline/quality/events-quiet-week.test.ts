import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildRawGates, runRawGate } from '../../scripts/database/quality-gates';

// A quiet week: on December 7, 2026 only 8 Archway groups listed an upcoming event, and a
// minimum of 10 calendar files stopped the nightly publish.
function writeCalendarFiles(root: string, count: number): string[] {
  const gate = buildRawGates(root).find((g) => g.name === 'events-detail.raw.json')!;
  fs.mkdirSync(path.dirname(gate.filePath), { recursive: true });
  const collectedAt = '2026-12-08T03:48:00Z';
  const pages = Array.from({ length: count }, (_, i) => ({
    url: `https://archway.ramapo.edu/ical/group${i}.ics`, sourceType: 'detail', fetchedAt: collectedAt, statusCode: 200,
    title: `Group ${i}`, links: [`https://archway.ramapo.edu/rsvp_boot?id=${i}`], externalLinks: [], sections: [], lists: [],
    tables: [], contacts: [], documents: [],
  }));
  fs.writeFileSync(gate.filePath, JSON.stringify({ version: '1.0', dataset: 'events-detail', collectedAt,
    seedUrls: ['https://archway.ramapo.edu/events'], stats: { pagesFetched: count, pagesFailed: 0, externalLinksSeen: 0 }, pages }));
  const errors: string[] = [];
  runRawGate(gate, errors);
  return errors.filter((e) => e.startsWith('events-detail.raw.json') && e.includes('successful pages'));
}

test('a week when few groups list events still passes the calendar file gate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-quiet-'));
  try {
    assert.deepEqual(writeCalendarFiles(root, 8), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('no calendar file with an event still fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-quiet-'));
  try {
    assert.equal(writeCalendarFiles(root, 0).length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
