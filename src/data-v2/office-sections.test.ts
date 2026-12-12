import assert from 'node:assert/strict';
import test from 'node:test';
import { pageKey, type CapturedPage } from '../directory/contact-evidence';
import { ATHLETICS_SITE_FOLDER, SITE_FRAME_PAGES, officeSectionPages, sectionSites, siteFolder, withoutSiteFrame } from './office-sections';

const page = (url: string, sections: CapturedPage['sections']): [string, CapturedPage] =>
  [pageKey(url), { url, fetchedAt: '2026-10-15T14:00:00.000Z', sections }];

test('a page belongs to the site its first folder on www.ramapo.edu names', () => {
  assert.equal(siteFolder('https://www.ramapo.edu/registrar/transcripts/'), 'registrar');
  assert.equal(siteFolder('https://ramapo.edu/Counseling/'), 'counseling');
  assert.equal(siteFolder('https://www.ramapoathletics.com/news/'), 'ramapoathletics');
  assert.equal(siteFolder('https://ramapoathletics.com/sports/2008/1/21/MembershipFAQ.aspx?id=7'), 'ramapoathletics');
  assert.equal(siteFolder('https://notramapoathletics.com/news/'), null);
  assert.equal(siteFolder('https://www.ramapo.edu/'), null);
});

test('only reviewed office sites are kept, each page with its sections less the reviewed cuts', () => {
  const pages = new Map([
    page('https://www.ramapo.edu/registrar/transcripts/', [
      { heading: 'How do I request a transcript?', text: '  Order it online through Parchment.  ' },
      { heading: 'Past Winners', text: 'Names of people.' },
      { heading: 'Empty', text: '   ' }]),
    page('https://www.ramapo.edu/news/story/', [{ heading: 'News', text: 'Not an office site.' }]),
  ]);
  const cuts = new Map([[pageKey('https://www.ramapo.edu/registrar/transcripts/'), [{ heading: 'Past Winners' }]]]);
  const rows = officeSectionPages(pages, new Set(['registrar']), cuts);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].folder, 'registrar');
  assert.deepEqual(rows[0].sections, [
    { heading: 'How do I request a transcript?', text: 'Order it online through Parchment.' }]);
  assert.match(rows[0].contentHash, /^[0-9a-f]{64}$/);
});

test("the athletics site's information pages are published as one site of their own", () => {
  const { folders } = sectionSites();
  assert.ok(folders.has(ATHLETICS_SITE_FOLDER));
  const url = 'https://ramapoathletics.com/sports/2018/9/26/intramurals-and-competitive-sports-clubs';
  const rows = officeSectionPages(new Map([page(url, [{ heading: 'Intramurals', text: 'Volleyball meets on Tuesdays.' }])]),
    folders, new Map());
  assert.deepEqual(rows.map(row => [row.folder, row.url]), [[ATHLETICS_SITE_FOLDER, url]]);
});

test('a page whose reviewed cut is no longer on it is left out rather than published uncut', () => {
  const pages = new Map([page('https://www.ramapo.edu/registrar/', [{ heading: 'Hours', text: '9 to 5' }])]);
  const cuts = new Map([[pageKey('https://www.ramapo.edu/registrar/'), [{ heading: 'Gone heading' }]]]);
  assert.deepEqual(officeSectionPages(pages, new Set(['registrar']), cuts), []);
});

test('a reviewed site owner holds only while its quote is on its own page in this capture', async () => {
  const { checkSiteOwners, withheldSiteOwnersReport } = await import('./office-sections');
  const url = 'https://www.ramapo.edu/myadvisor/contact/';
  const pages = new Map([page(url, [{ heading: 'Contact', text: 'The Center for Student Success  advises every student.' }])]);
  const site = { folder: 'myadvisor', owner: 'Center for Student Success (Academic Advising)', evidence_url: url,
    evidence_quote: 'the Center for Student Success advises', note: '' };
  assert.equal(checkSiteOwners({ reviewed_on: '2026-10-19', sites: [site] }, pages, new Set(['myadvisor'])).owners.length, 1);
  // A changed page withholds only its own owner (the te site, December 10, 2026); the publish goes on.
  const other = { ...site, folder: 'te', evidence_url: 'https://www.ramapo.edu/te/post-baccalaureate-programs/' };
  const changed = checkSiteOwners({ reviewed_on: '', sites: [{ ...site, evidence_quote: 'gone words' }, other] },
    pages, new Set(['myadvisor', 'te']));
  assert.deepEqual(changed.owners, []);
  assert.deepEqual(changed.withheld.map(item => [item.folder, /no longer on|not in this capture/.test(item.reason)]),
    [['myadvisor', true], ['te', true]]);
  assert.match(withheldSiteOwnersReport(changed.withheld) ?? '', /- te \(/);
  assert.equal(withheldSiteOwnersReport([]), null);
  assert.throws(() => checkSiteOwners({ reviewed_on: '', sites: [site] }, pages, new Set(['registrar'])),
    /not a reviewed office site/);
});

test('a section holding FAQ items is its own opening text and then one section per question', () => {
  const pages = new Map([page('https://www.ramapo.edu/registrar/faq/', [{ heading: 'FAQs',
    text: 'Below are questions. Can I transfer credits? Up to 65 credits. Is there a fee? $65.',
    questions: [{ question: 'Can I transfer credits?', answer: 'Up to 65 credits.' }, { question: 'Is there a fee?', answer: '$65.' }] }])]);
  const [row] = officeSectionPages(pages, new Set(['registrar']), new Map());
  assert.deepEqual(row.sections, [
    { heading: 'FAQs', text: 'Below are questions.' },
    { heading: 'Can I transfer credits?', text: 'Up to 65 credits.' },
    { heading: 'Is there a fee?', text: '$65.' }]);
});

test('a section said word for word on many pages is the site frame and is not published', () => {
  const frame = { heading: 'Follow Ramapo', text: 'Ramapo College Facebook (https://facebook.com/x)' };
  const pages = new Map(Array.from({ length: SITE_FRAME_PAGES }, (_, n) =>
    page(`https://www.ramapo.edu/registrar/p${n}/`, [{ heading: `Step ${n}`, text: `Do thing ${n}.` },
      { ...frame, text: n % 2 ? frame.text : `  ${frame.text.toUpperCase()} ` }])));
  pages.set(...page('https://www.ramapo.edu/registrar/missing/', [frame]));
  pages.set(...page('https://www.ramapo.edu/registrar/forms/', [
    { heading: 'Refund deadlines', text: '100% refund: September 1.' }]));
  pages.set(...page('https://www.ramapo.edu/registrar/forms2/', [
    { heading: 'Refund deadlines', text: '100% refund: September 1.' }]));
  const rows = officeSectionPages(pages, new Set(['registrar']), new Map());
  const kept = withoutSiteFrame(rows);
  // The frame is gone from every page; a page that was only frame is gone; a few repeats stay.
  assert.equal(kept.length, rows.length - 1);
  assert.ok(kept.every(row => row.sections.every(section => section.heading !== 'Follow Ramapo')));
  assert.equal(kept.filter(row => row.sections[0].heading === 'Refund deadlines').length, 2);
  const changed = kept.find(row => row.url.endsWith('/p0/'))!;
  assert.deepEqual(changed.sections, [{ heading: 'Step 0', text: 'Do thing 0.' }]);
  assert.notEqual(changed.contentHash, rows.find(row => row.url.endsWith('/p0/'))!.contentHash);
});

test('a page keeps the date it says it was last changed, and a page that says none has none', () => {
  const [key, dated] = page('https://www.ramapo.edu/healthservices/faq/', [{ heading: 'Hours', text: 'Open 9 to 5.' }]);
  const pages = new Map([[key, { ...dated, modifiedAt: '2025-01-29T21:09:46.000Z' }],
    page('https://www.ramapo.edu/healthservices/old/', [{ heading: 'Hours', text: 'Open 8 to 4.' }])]);
  const rows = officeSectionPages(pages, new Set(['healthservices']), new Map());
  assert.deepEqual(rows.map(row => [row.key, row.modifiedAt]), [
    ['www.ramapo.edu/healthservices/faq/', '2025-01-29T21:09:46.000Z'],
    ['www.ramapo.edu/healthservices/old/', undefined]]);
});

test('a section is published with its lines when the capture kept them', () => {
  const pages = new Map([page('https://www.ramapo.edu/tutoring/', [
    { heading: 'Calculus I', text: 'Walk-in Monday 1 PM Friday 2 PM',
      shaped: 'Walk-in: Monday 1 PM\nWalk-in: Friday 2 PM' },
    { heading: 'FAQ', text: 'Intro. Is it free? Yes. It is.', shaped: 'Intro.\nIs it free?\nYes.\nIt is.',
      questions: [{ question: 'Is it free?', answer: 'Yes. It is.', shaped: 'Yes.\nIt is.' }] }])]);
  const rows = officeSectionPages(pages, new Set(['tutoring']), new Map());
  assert.deepEqual(rows[0].sections, [
    { heading: 'Calculus I', text: 'Walk-in: Monday 1 PM\nWalk-in: Friday 2 PM' },
    { heading: 'FAQ', text: 'Intro.' },
    { heading: 'Is it free?', text: 'Yes.\nIt is.' }]);
});
