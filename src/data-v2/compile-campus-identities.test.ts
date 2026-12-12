import assert from 'node:assert/strict';
import test from 'node:test';
import profileUrlAliases from '../reference/campus-identity-url-aliases.json';
import type { CampusIdentities } from './campus-identities';
import { catalogConvenersArtifact, compileCampusIdentities, explicitCatalogConveners, explicitCatalogProgramFaculty, facultyRecordKey, type IdentitySnapshot } from './compile-campus-identities';
import type { ReviewedSchools } from './campus-schools';
import { courseSubjectsInput, subjectIdentityId } from './course-subjects';

const personId = '97d9efbf-6c8e-4549-8ec6-98c61e49e375';
const venueId = 'c3c6968f-407d-43f3-bab5-e06c37945991';
const programId = '4d39b206-5c1f-44be-950b-ec54dd67ca29';
const faculty = { name: 'Test Professor', school: 'School', email: 'prof@ramapo.edu', profileUrl: 'https://www.ramapo.edu/tas/faculty/test/', courses: ['CMPS 147 - Computer Science I', 'Some title with no code'], phone: '201-684-1111' };
const seed: CampusIdentities = { schema_version: 1, entities: [
  { id: personId, kind: 'person', name: 'Test Professor', aliases: [], links: [
    { collection: 'contacts', source_key: 'faculty', source_record_keys: [], selector: { field: 'faculty_identity', values: ['email:prof@ramapo.edu', 'url:https://www.ramapo.edu/tas/faculty/test'], evidence: 'Original profile and derived contact' } },
    { collection: 'faculty', source_key: 'faculty', source_record_keys: [], selector: { field: 'faculty_identity', values: ['email:prof@ramapo.edu', 'url:https://www.ramapo.edu/tas/faculty/test'], evidence: 'Original profile and unique institutional email' } },
  ] },
  { id: venueId, kind: 'venue', name: 'Birch Tree Inn', aliases: [], links: [
    { collection: 'dining_hours', source_key: 'dining', source_record_keys: [], selector: { field: 'name', values: ['Birch Tree Inn'], evidence: 'Reviewed official venue' } },
    { collection: 'menu', source_key: 'dining', source_record_keys: [], selector: { field: 'menu_venue', values: ['Birch Tree Inn'], evidence: 'Collector explicitly serves this venue' } },
  ] },
  { id: programId, kind: 'program', name: 'Computer Science BS', aliases: [], links: [
    { collection: 'programs', source_key: 'academic-programs', source_record_keys: [], selector: { field: 'catalog_code', values: ['TS-BS-CMPS'], evidence: 'Original catalog code' } },
  ] },
] };
function snapshot(): IdentitySnapshot { return {
  campus_contacts: [{ source_key: 'faculty', source_record_key: 'faculty:test-professor:school', name: 'Test Professor', email: faculty.email, phone: '201-684-9999' }],
  campus_hours: [], dining_hours: [{ source_key: 'dining', source_record_key: 'Birch Tree Inn:Monday', name: 'Birch Tree Inn', day: 'Monday', schedule: 'Lunch: 11:00am - 2:00pm' }],
  menu_items: [{ source_key: 'dining', source_record_key: '2026-09-21:Lunch:Station:Food', meal: 'Lunch', valid_from: '2026-09-21' }],
  programs: [{ source_key: 'academic-programs', source_record_key: 'School:Computer Science BS', name: 'Computer Science BS' }],
  artifacts: { faculty: [structuredClone(faculty)], courses: { 'CMPS 147': { code: 'CMPS 147', name: 'COMPUTER SCIENCE I' } }, programs: { schools: [{ school: 'School', majors: [{ name: 'Computer Science BS', catalogCode: 'TS-BS-CMPS', convener: { name: 'Wrong fallback' } }] }] } },
}; }
const raw = { scrapedAt: '2026-09-20T01:02:03Z', programs: [{ code: 'TS-BS-CMPS', customFields: { rJQmj: `<p><a href="${faculty.profileUrl}">Test Professor</a></p>`, xiQxl: '<p>Wrong fallback</p>' } }] };

test('compiled source links and evidence retain originals and preserve field conflicts', () => {
  const input = snapshot(); const before = structuredClone(input);
  const result = compileCampusIdentities(seed, input, raw);
  assert.deepEqual(input, before);
  assert.equal(result.registry.entities[0].id, personId);
  assert.equal(result.report.linked_records.contacts, 1);
  assert.equal(result.report.relationships.convener, 1);
  assert.equal(result.report.relationships.profile_course, 1);
  assert.equal(result.registry.entities[0].relationships?.[0].type, 'profile_course');
  assert.equal('selector' in result.registry.entities[0].links[0], false);
  assert.ok(result.report.unresolved.some(r => r.reason.includes('no explicit catalog code') && r.kind === 'missing_connection'));
  assert.ok(result.report.unresolved.every(r => ['unlinked_record', 'missing_connection', 'no_records', 'note'].includes(r.kind)));
  // Both reviewed person fields are kept verbatim so every relationship can be rechecked.
  assert.deepEqual(catalogConvenersArtifact(raw), { collected_at: raw.scrapedAt, source_url: 'https://app.coursedog.com/api/v1/cm/ramapo_banner_ethos/programs/search/%24filters', programs: [{ catalogCode: 'TS-BS-CMPS', catalogUrl: 'https://catalog.ramapo.edu/programs/TS-BS-CMPS', customFields: { rJQmj: raw.programs[0].customFields.rJQmj, xiQxl: raw.programs[0].customFields.xiQxl } }] });
  assert.deepEqual(catalogConvenersArtifact({ programs: [{ code: 'X', customFields: { other: '<p>x</p>' } }] }).programs, []);
});

test('refresh resolves renamed contacts/profiles and newly ingested meals/exceptions without changing identity', () => {
  const input = snapshot();
  const renamed = input.artifacts.faculty as typeof faculty[];
  renamed[0].name = 'Renamed Professor'; renamed[0].profileUrl = 'https://www.ramapo.edu/new/faculty/renamed/';
  input.campus_contacts[0].name = 'Renamed Professor'; input.campus_contacts[0].source_record_key = 'faculty:renamed-professor:school';
  input.menu_items = [{ source_key: 'dining', source_record_key: '2026-09-22:Dinner:Station:New Food' }];
  input.dining_hours.push({ source_key: 'dining', source_record_key: 'Birch Tree Inn:Monday:2026-09-21:2026-09-22', name: 'Birch Tree Inn', schedule: 'Closed', valid_from: '2026-09-21', valid_until: '2026-09-22' });
  const result = compileCampusIdentities(seed, input);
  assert.equal(result.registry.entities[0].id, personId);
  assert.ok(result.registry.entities[0].aliases.includes('Renamed Professor'));
  assert.equal(result.registry.entities[0].links[0].source_record_keys[0], 'faculty:renamed-professor:school');
  assert.deepEqual(result.registry.entities[1].links.find(l => l.collection === 'menu')?.source_record_keys, ['2026-09-22:Dinner:Station:New Food']);
  assert.equal(result.registry.entities[1].links[0].source_record_keys.length, 2);
});

test('unknown/missing sections and broken keys are reported without discarding available sections', () => {
  const input = snapshot(); input.dining_hours = [];
  const map = structuredClone(seed);
  map.entities[0].links.push({ collection: 'campus_hours', source_key: 'campus-hours', source_record_keys: ['Missing Office:Monday'] });
  const result = compileCampusIdentities(map, input);
  assert.equal(result.registry.entities[0].links.length, 2);
  assert.equal(result.registry.entities[1].links[0].collection, 'menu');
  assert.ok(result.report.unresolved.some(r => r.entity === 'Birch Tree Inn' && r.collection === 'dining_hours'));
});

test('shared aliases are not merged; reused email or shared faculty directory URL does not cross-link people', () => {
  const input = snapshot();
  (input.artifacts.faculty as typeof faculty[]).push({ ...faculty, name: 'Different Person' });
  input.campus_contacts.push({ ...input.campus_contacts[0], name: 'Different Person', source_record_key: 'faculty:different-person:school' });
  const result = compileCampusIdentities(seed, input, raw);
  assert.equal(result.registry.entities.some(e => e.id === personId), false);
  assert.equal(result.report.relationships.convener, undefined);
  assert.notEqual(facultyRecordKey({ ...faculty, email: 'one@ramapo.edu' }), facultyRecordKey({ ...faculty, email: 'two@ramapo.edu' }));
});

test('repeated compilation is deterministic and does not append duplicate links', () => {
  const first = compileCampusIdentities(seed, snapshot(), raw);
  const second = compileCampusIdentities(seed, snapshot(), raw);
  assert.deepEqual(second, first);
});

test('convener is only established by the reviewed explicit field, never first faculty or lone link elsewhere', () => {
  assert.equal(explicitCatalogConveners({ programs: [{ code: 'P', customFields: { xiQxl: raw.programs[0].customFields.rJQmj } }] }).size, 0);
  const result = compileCampusIdentities(seed, snapshot(), { programs: [] });
  assert.equal(result.report.relationships.convener, undefined);
  assert.ok(result.report.unresolved.some(r => r.reason.includes('first-faculty fallback') && r.kind === 'missing_connection'));
});

test('listed faculty come only from the explicit Program Faculty field, through reviewed redirects', () => {
  const [redirect] = profileUrlAliases.aliases;
  const input = snapshot();
  (input.artifacts.faculty as typeof faculty[])[0].profileUrl = `${redirect.to}/`;
  const listing = { programs: [{ code: 'TS-BS-CMPS', customFields: { xiQxl: [
    `<p><a href="${redirect.from}">Old profile URL</a></p>`, `<p><a href="${redirect.to}/">Current profile URL</a></p>`,
    '<p><a href="https://www.ramapo.edu/tas/faculty/nobody">Nobody</a></p>', '<p><a href="https://www.ramapo.edu/majors/">Not a profile</a></p>',
  ].join('') } }] };
  const result = compileCampusIdentities(seed, input, listing);
  // Two URLs for one person are one listing, and a listing never makes a convener.
  assert.deepEqual(result.registry.entities.find(e => e.id === programId)?.relationships, [{ type: 'listed_faculty', target_entity_id: personId, evidence: [
    { collection: 'programs', source_key: 'academic-programs', source_record_key: 'School:Computer Science BS', field: 'customFields.xiQxl', source_url: 'https://catalog.ramapo.edu/programs/TS-BS-CMPS' },
  ] }]);
  assert.equal(result.report.relationships.convener, undefined);
  assert.ok(result.report.unresolved.some(r => r.reason === 'Explicit Program Faculty profile URL https://www.ramapo.edu/tas/faculty/nobody resolves to 0 person identities.' && r.kind === 'missing_connection'));
});

test('a convener field or the published faculty array never creates a listing', () => {
  const input = snapshot();
  const program = (input.artifacts.programs as { schools: { majors: Record<string, unknown>[] }[] }).schools[0].majors[0];
  program.faculty = [{ name: faculty.name, email: faculty.email, profileUrl: faculty.profileUrl }];
  const result = compileCampusIdentities(seed, input, raw);
  assert.equal(result.report.relationships.convener, 1);
  assert.equal(result.report.relationships.listed_faculty, undefined);
  assert.ok(result.report.unresolved.some(r => r.reason === 'No explicit catalog Program Faculty-field profile link.' && r.kind === 'missing_connection'));
  assert.equal(explicitCatalogProgramFaculty({ programs: [{ code: 'P', customFields: { rJQmj: raw.programs[0].customFields.rJQmj } }] }).size, 0);
});

test('the committed campus map adds room-prefix buildings and office locations to the registry', () => {
  const input = snapshot();
  input.campus_contacts[0].office = 'ASB-409';
  const campusMap = { source: 'https://api.concept3d.com/locations?map=2292', generatedAt: '2026-08-27T16:58:11.587Z', buildings: [
    { name: 'Anisfield School of Business (ASB)', category: 'Academic Buildings', mapUrl: 'https://map.ramapo.edu/?id=2292#!m/1133424?sbc/', aliases: ['asb'], roomPrefixes: ['ASB'] },
  ] };
  const result = compileCampusIdentities(seed, input, raw, { campusMap });
  const building = result.registry.entities.find(e => e.kind === 'building');
  assert.equal(building?.name, 'Anisfield School of Business (ASB)');
  assert.deepEqual(result.registry.entities.find(e => e.id === personId)?.relationships?.filter(r => r.type === 'office_at'), [
    { type: 'office_at', target_entity_id: building?.id, evidence: [{ collection: 'contacts', source_key: 'faculty', source_record_key: 'faculty:test-professor:school', field: 'office' }] },
  ]);
  assert.equal(result.report.identities_by_kind.building, 1);
  assert.equal(result.report.relationships.office_at, 1);
  assert.equal(result.campusBuildings.buildings[0].concept3d_id, '1133424');
  // Without the map there are no buildings, and nothing else changes.
  const without = compileCampusIdentities(seed, snapshot(), raw);
  assert.equal(without.registry.entities.some(e => e.kind === 'building'), false);
  assert.deepEqual(without.campusBuildings.buildings, []);
});

test('the coverage report traces every alias to the rule and evidence that put it there', () => {
  const reviewed = structuredClone(seed);
  reviewed.entities[2].aliases = ['CS'];
  const input = snapshot();
  input.campus_contacts[0].name = 'Dr. Test Professor';
  const campusMap = { source: 'https://api.concept3d.com/locations?map=2292', generatedAt: '2026-08-27T16:58:11.587Z', buildings: [
    { name: 'Student Center (SC)', category: 'Buildings', mapUrl: 'https://map.ramapo.edu/?id=2292#!m/1133351?sbc/', roomPrefixes: ['SC'] },
  ] };
  const identityReviews = { aliases: [{ entity_id: venueId, entity: 'Birch Tree Inn', alias: 'Birch', reviewed_at: '2026-09-23', note: 'Approved.' }] };
  const { registry, report } = compileCampusIdentities(reviewed, input, raw, { campusMap, identityReviews });
  assert.equal(report.alias_sources.length, registry.entities.reduce((total, entity) => total + entity.aliases.length, 0));
  assert.deepEqual(report.alias_sources.map(r => [r.kind, r.entity, r.alias, r.sources]), [
    ['person', 'Test Professor', 'Dr. Test Professor', [{ basis: 'record_name', evidence: { collection: 'contacts', source_key: 'faculty', source_record_key: 'faculty:test-professor:school', field: 'name' } }]],
    ['venue', 'Birch Tree Inn', 'Birch', [{ basis: 'human_reviewed', reviewed_at: '2026-09-23', note: 'Approved.' }]],
    ['program', 'Computer Science BS', 'CS', [{ basis: 'identity_map' }]],
    ['program', 'Computer Science BS', 'Computer Science', [{ basis: 'program_family' }]],
    ['building', 'Student Center (SC)', 'SC', [{ basis: 'abbreviation' }]],
    ['building', 'Student Center (SC)', 'Student Center', [{ basis: 'abbreviation' }]],
  ]);
});

test('distinct catalog programs with colliding original record keys remain unresolved', () => {
  const input = snapshot();
  (input.artifacts.programs as { schools: { majors: Record<string, unknown>[] }[] }).schools[0].majors.push({ name: 'Computer Science BS', catalogCode: 'OTHER' });
  const result = compileCampusIdentities(seed, input, raw);
  assert.equal(result.registry.entities.some(e => e.id === programId), false);
  assert.ok(result.report.unresolved.some(r => r.collection === 'programs'));
});

test('disagreeing independent anchors cannot silently merge a reassigned email with its previous owner', () => {
  const input = snapshot();
  const people = input.artifacts.faculty as typeof faculty[];
  people[0].email = 'changed@ramapo.edu';
  people.push({ ...faculty, name: 'New Account Owner', profileUrl: 'https://www.ramapo.edu/new/faculty/different/' });
  input.campus_contacts[0].email = 'changed@ramapo.edu';
  input.campus_contacts.push({ source_key: 'faculty', source_record_key: 'faculty:new-account-owner:school', email: faculty.email, name: 'New Account Owner' });
  const result = compileCampusIdentities(seed, input);
  assert.equal(result.registry.entities.some(e => e.id === personId), false);
  assert.ok(result.report.unresolved.some(r => r.reason.includes('multiple distinct subjects') && r.kind === 'missing_connection'));
});

test('a program links every graduation plan the plan index names by its catalog code', () => {
  const graduationPlans = { plans: [
    { id: 'plan-2026', programCodes: ['TS-BS-CMPS'], limitations: [] },
    { id: 'plan-2025', programCodes: ['TS-BS-CMPS'], limitations: [] },
    { id: 'retired-major', programCodes: ['TS-BS-GONE'], limitations: [] },
    { id: 'no-code', programCodes: [], limitations: ['The index gives this plan no program code, so it is not linked to a catalog program.'] },
  ] };
  const result = compileCampusIdentities(seed, snapshot(), raw, { graduationPlans });
  const program = result.registry.entities.find(entity => entity.id === programId)!;
  assert.deepEqual(program.links.find(link => link.collection === 'graduation_plans'),
    { collection: 'graduation_plans', source_key: 'graduation-plans', source_record_keys: ['plan-2025', 'plan-2026'] });
  const unlinked = new Map(result.report.unresolved.filter(issue => issue.collection === 'graduation_plans').map(issue => [issue.record, issue.reason]));
  assert.deepEqual([...unlinked.keys()].sort(), ['no-code', 'retired-major']);
  assert.match(unlinked.get('retired-major')!, /TS-BS-GONE/);
  assert.match(unlinked.get('no-code')!, /no program code/);
  assert.ok(result.report.unresolved.filter(issue => issue.collection === 'graduation_plans').every(issue => issue.kind === 'unlinked_record'));
  // Without plans, and for the release's own plans artifact, nothing else changes.
  assert.equal(compileCampusIdentities(seed, snapshot(), raw).registry.entities.find(entity => entity.id === programId)!
    .links.some(link => link.collection === 'graduation_plans'), false);
  const own = snapshot(); own.artifacts['graduation-plans'] = graduationPlans;
  assert.ok(compileCampusIdentities(seed, own, raw).registry.entities.find(entity => entity.id === programId)!
    .links.some(link => link.collection === 'graduation_plans'));
  assert.throws(() => compileCampusIdentities(seed, snapshot(), raw, { graduationPlans: { plans: [{ programCodes: [] }] } }), /no ID or program links/);
});

test('a program links the public program pages that link its catalog code as their own', () => {
  const majorPages = { pages: [
    { id: 'cs-page', programCodes: ['TS-BS-CMPS'], limitations: [] },
    { id: 'gone-major', programCodes: ['TS-BS-GONE'], limitations: [] },
    { id: 'no-link', programCodes: [], limitations: ['The page links no catalog program of its own, so it is not linked to one.'] },
  ] };
  const result = compileCampusIdentities(seed, snapshot(), raw, { majorPages });
  const program = result.registry.entities.find(entity => entity.id === programId)!;
  assert.deepEqual(program.links.find(link => link.collection === 'major_pages'),
    { collection: 'major_pages', source_key: 'major-pages', source_record_keys: ['cs-page'] });
  const unlinked = new Map(result.report.unresolved.filter(issue => issue.collection === 'major_pages').map(issue => [issue.record, issue.reason]));
  assert.deepEqual([...unlinked.keys()].sort(), ['gone-major', 'no-link']);
  assert.match(unlinked.get('gone-major')!, /TS-BS-GONE this page names/);
  assert.match(unlinked.get('no-link')!, /links no catalog program of its own/);
  assert.ok(result.report.unresolved.filter(issue => issue.collection === 'major_pages').every(issue => issue.kind === 'unlinked_record'));
  const own = snapshot(); own.artifacts['major-pages'] = majorPages;
  assert.ok(compileCampusIdentities(seed, own, raw).registry.entities.find(entity => entity.id === programId)!
    .links.some(link => link.collection === 'major_pages'));
  assert.throws(() => compileCampusIdentities(seed, snapshot(), raw, { majorPages: { pages: [{ programCodes: [] }] } }), /no ID or program links/);
});

test('two offices that publish one role email each keep their own contact by their reviewed key', async () => {
  // The ID Card Room's page lists publicsafety@ramapo.edu, the address Public Safety (Emergency) is known by.
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const contact = (key: string, name: string) => ({ source_key: 'campus-directory', source_record_key: key, name, email: 'publicsafety@ramapo.edu', phone: '(201) 684-6666' });
  input.campus_contacts = [contact('office:public-safety-emergency', 'Public Safety (Emergency)'), contact('office:id-card-room', 'ID Card Room')];
  const result = compileCampusIdentities(real, input);
  const contactKeys = (name: string) => result.registry.entities.find(e => e.name === name)!
    .links.find(l => l.collection === 'contacts')!.source_record_keys;
  assert.deepEqual(contactKeys('Public Safety (Emergency)'), ['office:public-safety-emergency']);
  assert.deepEqual(contactKeys('ID Card Room'), ['office:id-card-room']);
  // The shared address is no longer a unique anchor for either, so neither claims the other's record.
  assert.equal(result.report.unresolved.some(issue => issue.collection === 'contacts' && issue.kind === 'unlinked_record'
    && /public-safety-emergency|id-card-room/.test(issue.record ?? '')), false);
});

test('every office whose own page prints hours links exactly those records, and no office links two schedules', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const { OFFICE_HOURS_PAGES } = await import('../../ingestion/campus-hours');
  const input = snapshot();
  // A unit that is an Archway group links its schedules through its reviewed desk contact, once.
  const { archway_contacts: desks } = (await import('../reference/campus-identity-reviews.json')).default as { archway_contacts: Array<{ hours?: string[] }> };
  const deskHours = desks.flatMap(desk => desk.hours ?? []);
  assert.equal(new Set(deskHours).size, deskHours.length);
  for (const name of deskHours) assert.ok(OFFICE_HOURS_PAGES.some(office => office.name === name), name);
  const names = [...new Set(OFFICE_HOURS_PAGES.map(office => office.name))].filter(name => !deskHours.includes(name));
  input.campus_hours = names.flatMap(name => ['Monday', 'Tuesday'].map(day =>
    ({ source_key: 'campus-hours', source_record_key: `${name}:${day}`, name, day, schedule: '8:30am-4:30pm' })));
  const result = compileCampusIdentities(real, input);
  const owners = new Map<string, string[]>();
  for (const entity of result.registry.entities) {
    for (const link of entity.links.filter(l => l.collection === 'campus_hours')) {
      for (const key of link.source_record_keys) owners.set(key, [...(owners.get(key) ?? []), entity.name]);
    }
  }
  // Each schedule name (an office's regular, Summer, early-arrival or service schedule) belongs to exactly one office.
  const selectedBy = new Map<string, string[]>();
  for (const entity of real.entities) {
    for (const link of entity.links.filter(l => l.collection === 'campus_hours')) {
      for (const value of link.selector?.values ?? []) selectedBy.set(value, [...(selectedBy.get(value) ?? []), entity.name]);
    }
  }
  for (const name of names) {
    assert.equal(selectedBy.get(name)?.length, 1, `${name} is selected by exactly one office`);
    for (const day of ['Monday', 'Tuesday']) assert.deepEqual(owners.get(`${name}:${day}`), selectedBy.get(name), `${name} ${day}`);
  }
  assert.equal(result.report.unresolved.some(issue => issue.collection === 'campus_hours' && names.some(name => (issue.record ?? '').includes(name))), false);
  // An office has one hours link. It may select several named, season-scoped schedules; no name is shared by two offices.
  for (const entity of real.entities) {
    assert.ok(entity.links.filter(l => l.collection === 'campus_hours').length <= 1, `${entity.name} has two hours links`);
  }
  for (const [name, offices] of selectedBy) assert.equal(offices.length, 1, `${name} is selected by ${offices.join(' and ')}`);
});

test('the Counseling Center, both Public Safety offices and the IT Help Desk link their own hours by name', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const names = ['Counseling Center', 'Public Safety (Emergency)', 'Public Safety (Non-Emergency)', 'IT Help Desk', 'Registrar'];
  input.campus_hours = names.flatMap(name => ['Monday', 'Tuesday'].map(day =>
    ({ source_key: 'campus-hours', source_record_key: `${name}:${day}`, name, day, schedule: '8:30am-4:30pm' })));
  const result = compileCampusIdentities(real, input);
  for (const name of names) {
    const links = result.registry.entities.find(e => e.name === name)!.links.filter(l => l.collection === 'campus_hours');
    assert.deepEqual(links.map(l => l.source_record_keys), [[`${name}:Monday`, `${name}:Tuesday`]], name);
  }
});

test("a schedule's name is not an alias of the office whose hours it is", async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  input.campus_hours = ['Counseling Center', 'Counseling Center (Summer)'].flatMap(name => ['Monday', 'Tuesday'].map(day =>
    ({ source_key: 'campus-hours', source_record_key: `${name}:${day}`, name, day, schedule: '8:30am-4:30pm' })));
  const result = compileCampusIdentities(real, input);
  const counseling = result.registry.entities.find(e => e.name === 'Counseling Center')!;
  assert.deepEqual(counseling.links.find(l => l.collection === 'campus_hours')!.source_record_keys.length, 4);
  assert.equal(counseling.aliases.includes('Counseling Center (Summer)'), false);
});

test("an office links the captured pages of the folder its reviewed website names, and two offices sharing one site both do", async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const site = (url: string) => ({ evidence: { website: { url } } });
  const contact = (key: string, name: string, url: string) => ({ source_key: 'campus-directory', source_record_key: key, name,
    email: `${key.replace(/\W/g, '')}@ramapo.edu`, normalization_metadata: site(url) });
  input.campus_contacts = [
    contact('office:public-safety-emergency', 'Public Safety (Emergency)', 'https://www.ramapo.edu/publicsafety/'),
    contact('office:public-safety-non-emergency', 'Public Safety (Non-Emergency)', 'https://www.ramapo.edu/publicsafety/'),
    contact('office:counseling-center', 'Counseling Center', 'https://www.ramapo.edu/counseling/')];
  const page = (key: string, folder: string) => ({ source_key: 'office-pages', source_record_key: key, site_folder: folder });
  input.office_sections = [page('www.ramapo.edu/publicsafety/parking/', 'publicsafety'),
    page('www.ramapo.edu/counseling/faq/', 'counseling'), page('www.ramapo.edu/policies/', 'policies')];
  const result = compileCampusIdentities(real, input);
  const pages = (name: string) => result.registry.entities.find(e => e.name === name)
    ?.links.find(l => l.collection === 'office_sections')?.source_record_keys;
  assert.deepEqual(pages('Counseling Center'), ['www.ramapo.edu/counseling/faq/']);
  assert.deepEqual(pages('Public Safety (Emergency)'), ['www.ramapo.edu/publicsafety/parking/']);
  assert.deepEqual(pages('Public Safety (Non-Emergency)'), ['www.ramapo.edu/publicsafety/parking/']);
  // A site no office names (the college-wide policies folder) links to no office.
  assert.equal(result.registry.entities.some(e => e.links.some(l => l.collection === 'office_sections'
    && l.source_record_keys.includes('www.ramapo.edu/policies/'))), false);
});

test("an office whose website is a page in another office's site links only the pages under its own address", async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const contact = (key: string, name: string, url: string) => ({ source_key: 'campus-directory', source_record_key: key, name,
    email: `${key.replace(/\W/g, '')}@ramapo.edu`, normalization_metadata: { evidence: { website: { url } } } });
  input.campus_contacts = [
    contact('office:public-safety-non-emergency', 'Public Safety (Non-Emergency)', 'https://www.ramapo.edu/publicsafety/'),
    contact('office:id-card-room', 'ID Card Room', 'https://www.ramapo.edu/publicsafety/id-cards/')];
  const page = (key: string) => ({ source_key: 'office-pages', source_record_key: key, site_folder: 'publicsafety' });
  input.office_sections = [page('www.ramapo.edu/publicsafety/parking/'), page('www.ramapo.edu/publicsafety/id-cards/'),
    page('www.ramapo.edu/publicsafety/id-cards/lost/')];
  const result = compileCampusIdentities(real, input);
  const pages = (name: string) => result.registry.entities.find(e => e.name === name)
    ?.links.find(l => l.collection === 'office_sections')?.source_record_keys;
  assert.deepEqual(pages('ID Card Room'), ['www.ramapo.edu/publicsafety/id-cards/', 'www.ramapo.edu/publicsafety/id-cards/lost/']);
  assert.equal(pages('Public Safety (Non-Emergency)')?.length, 3);
  // With no office at the site itself, still only its own pages: /about/ is not Transportation's.
  const lone = snapshot();
  lone.campus_contacts = [contact('office:transportation-services', 'Transportation Services',
    'https://www.ramapo.edu/about/transportation-services/')];
  lone.office_sections = [{ source_key: 'office-pages', source_record_key: 'www.ramapo.edu/about/accreditation/', site_folder: 'about' },
    { source_key: 'office-pages', source_record_key: 'www.ramapo.edu/about/transportation-services/', site_folder: 'about' }];
  const alone = compileCampusIdentities(real, lone).registry.entities.find(e => e.name === 'Transportation Services');
  assert.deepEqual(alone?.links.find(l => l.collection === 'office_sections')?.source_record_keys,
    ['www.ramapo.edu/about/transportation-services/']);
});

test('an office also links the pages of a site the reviewed site owners give it', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const owners = (await import('../reference/office-site-owners.json')).default as { sites: Array<{ folder: string; owner: string }> };
  const site = owners.sites.find(entry => entry.folder === 'myadvisor')!;
  const input = snapshot();
  // The office's own directory contact, by the key its reviewed selector names.
  const seeded = real.entities.find(entity => entity.name === site.owner)!;
  const contact = seeded.links.find(link => link.collection === 'contacts')!;
  const key = String(contact.selector!.values[0]).replace(/^key:/, '');
  input.campus_contacts = [{ source_key: contact.source_key, source_record_key: key, name: site.owner }];
  input.office_sections = [{ source_key: 'office-pages', source_record_key: 'www.ramapo.edu/myadvisor/', site_folder: 'myadvisor' }];
  const result = compileCampusIdentities(real, input);
  const owner = result.registry.entities.find(e => e.name === site.owner);
  assert.ok(owner, `${site.owner} is an identity`);
  assert.deepEqual(owner!.links.find(l => l.collection === 'office_sections')?.source_record_keys,
    ['www.ramapo.edu/myadvisor/']);
  // An owner withheld tonight (its evidence page changed) does not link the site.
  const withheld = compileCampusIdentities(real, input, undefined, { siteOwners: owners.sites.filter(entry => entry !== site) });
  assert.equal(withheld.registry.entities.find(e => e.name === site.owner)!.links
    .find(l => l.collection === 'office_sections')?.source_record_keys.includes('www.ramapo.edu/myadvisor/') ?? false, false);
});

test("a current topic links its own site's captured pages that no office links; a retired one links none", async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const topic = (name: string, status: string, url: string) => ({ source_key: 'office-pages', source_record_key: name,
    name, status, url });
  input.campus_topics = [topic('Scholarships', 'current', 'https://www.ramapo.edu/scholarships/faqs/'),
    topic('Provisional Teacher Program', 'retired', 'https://www.ramapo.edu/ptp/')];
  const page = (key: string, folder: string) => ({ source_key: 'office-pages', source_record_key: key, site_folder: folder });
  input.office_sections = [page('www.ramapo.edu/scholarships/faqs/', 'scholarships'),
    page('www.ramapo.edu/scholarships/', 'scholarships'), page('www.ramapo.edu/ptp/', 'ptp')];
  const result = compileCampusIdentities(real, input);
  const pages = (name: string) => result.registry.entities.find(e => e.name === name)
    ?.links.find(l => l.collection === 'office_sections')?.source_record_keys;
  assert.deepEqual(pages('Scholarships'), ['www.ramapo.edu/scholarships/', 'www.ramapo.edu/scholarships/faqs/']);
  assert.equal(pages('Provisional Teacher Program'), undefined);
});

test('a program links the requirement groups the catalog lists for it, and a shared group links to each program', async () => {
  const { validateCampusIdentities } = await import('./campus-identities');
  const program = (id: string, name: string, groups: string[]) => ({ id, kind: 'program' as const, name, aliases: [],
    links: [{ collection: 'programs' as const, source_key: 'academic-programs', source_record_keys: [`catalog:${name}`] },
      { collection: 'requirement_groups' as const, source_key: 'program-requirement-groups', source_record_keys: groups }] });
  const registry = { schema_version: 1 as const, entities: [
    program('11111111-1111-4111-8111-111111111111', 'A', ['g-shared', 'g-a']),
    program('22222222-2222-4222-8222-222222222222', 'B', ['g-shared'])] };
  assert.doesNotThrow(() => validateCampusIdentities(registry));
});

test('each catalog course is an identity of its own, linked to its course record by its code', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  input.artifacts.courses = { 'CMPS 147': { code: 'CMPS 147', name: 'COMPUTER SCIENCE I' } };
  const result = compileCampusIdentities(real, input);
  const course = result.registry.entities.find(e => e.kind === 'course' && e.name === 'CMPS 147');
  assert.ok(course);
  assert.equal(course!.id, result.courseIdentities.courses[0].id);
  assert.deepEqual(course!.links, [{ collection: 'courses', source_key: 'academic-programs', source_record_keys: ['CMPS 147'] }]);
  assert.equal(result.courseIdentities.courses[0].url, 'https://catalog.ramapo.edu/courses/CMPS147');
});

test('a college policy page links to the office its Responsible Unit names', async () => {
  const { responsibleUnit } = await import('./compile-campus-identities');
  const header = [{ heading: 'Graduate Assistants', text: 'Policy Number: | 481; Responsible Unit: | Payroll; Approval Authority: | President' }];
  assert.equal(responsibleUnit(header), 'Payroll');
  assert.equal(responsibleUnit([{ heading: 'x', text: 'no header here' }]), null);
  // Without a Responsible Unit header, the office a Contacts section names.
  assert.equal(responsibleUnit([{ heading: 'Policy', text: 'Students may file a complaint.' },
    { heading: 'Contacts', text: 'Office of the General Counsel' },
    { heading: 'Procedure', text: 'The amendment moved the responsibility for this policy.' }]), 'Office of the General Counsel');
  assert.equal(responsibleUnit([{ heading: 'Contacts', text: 'Office of the Controller (201) 684-7500' }]),
    'Office of the Controller');
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const input = snapshot();
  const seeded = real.entities.find(entity => entity.name === 'Payroll')!;
  const contact = seeded.links.find(link => link.collection === 'contacts')!;
  input.campus_contacts = [{ source_key: contact.source_key, source_record_key: String(contact.selector!.values[0]).replace(/^key:/, ''), name: 'Payroll' }];
  input.office_sections = [
    { source_key: 'office-pages', source_record_key: 'www.ramapo.edu/policies/policy/481/', site_folder: 'policies', sections: header },
    { source_key: 'office-pages', source_record_key: 'www.ramapo.edu/policies/policy/1/', site_folder: 'policies',
      sections: [{ heading: 'x', text: 'Responsible Unit: | Administration and Finance;' }] }];
  const result = compileCampusIdentities(real, input);
  const payroll = result.registry.entities.find(e => e.name === 'Payroll')!;
  assert.deepEqual(payroll.links.find(l => l.collection === 'office_sections')?.source_record_keys,
    ['www.ramapo.edu/policies/policy/481/']);
});

test("the catalog's academic policies link to the office its index names, under their own source", async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const owner = (await import('../reference/catalog-policies-owner.json')).default as { owner: string; folder: string };
  const input = snapshot();
  const seeded = real.entities.find(entity => entity.name === owner.owner)!;
  const contact = seeded.links.find(link => link.collection === 'contacts')!;
  input.campus_contacts = [{ source_key: contact.source_key, source_record_key: String(contact.selector!.values[0]).replace(/^key:/, ''), name: owner.owner }];
  input.office_sections = [
    { source_key: 'catalog-policies', source_record_key: 'catalog.ramapo.edu/pages/ABC/#used-name', site_folder: owner.folder },
    { source_key: 'office-pages', source_record_key: 'www.ramapo.edu/provost/', site_folder: 'provost' }];
  const result = compileCampusIdentities(real, input);
  const provost = result.registry.entities.find(e => e.name === owner.owner)!;
  const links = provost.links.filter(l => l.collection === 'office_sections');
  assert.deepEqual(links.find(l => l.source_key === 'catalog-policies')?.source_record_keys,
    ['catalog.ramapo.edu/pages/ABC/#used-name']);
  assert.ok(links.every(l => l.source_record_keys.every(key => l.source_key === 'catalog-policies' ? key.startsWith('catalog.') : !key.startsWith('catalog.'))));
});

test('the compile links courses to their requisites and cross-listings, subjects to their school and programs to their department', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const schools = (await import('../reference/campus-schools.json')).default as unknown as ReviewedSchools;
  const subjects = (await import('../reference/course-subjects.json')).default;
  const subjectsSource = (await import('../reference/course-subjects.source.json')).default;
  const input = snapshot();
  input.artifacts.courses = {
    'CMPS 147': { code: 'CMPS 147', name: 'COMPUTER SCIENCE I', school: 'Science, Nursing and Health', requisites: [] },
    'CMPS 148': { code: 'CMPS 148', name: 'COMPUTER SCIENCE II', school: 'Science, Nursing and Health',
      requisites: [{ section: 'Prerequisite', rule: { name: 'Prerequisite Course', condition: 'completedAllOf', items: [{ codes: [{ code: 'CMPS 147', name: 'COMPUTER SCIENCE I' }], logic: 'and' }] } }] },
    'CMPS 364': { code: 'CMPS 364', name: 'DATA MINING', school: 'Science, Nursing and Health', description: 'This course is cross-listed with CMPS 147.' },
  };
  (input.artifacts.programs as { schools: { majors: Record<string, unknown>[] }[] }).schools[0].majors[0].conveningGroups = ['Computer Science (CMPS)'];
  const result = compileCampusIdentities(real, input, raw, { campusSchools: schools, courseSubjects: courseSubjectsInput(subjectsSource, subjects) });
  const byName = new Map(result.registry.entities.map(e => [`${e.kind}:${e.name}`, e]));
  const targets = (key: string, type: string) => (byName.get(key)?.relationships ?? []).filter(r => r.type === type)
    .map(r => 'target_entity_id' in r ? result.registry.entities.find(e => e.id === r.target_entity_id)?.name : undefined);
  assert.deepEqual(targets('course:CMPS 148', 'requires'), ['CMPS 147']);
  assert.deepEqual(targets('course:CMPS 147', 'cross_listed'), ['CMPS 364']);
  assert.deepEqual(targets('subject:Computer Science (CMPS)', 'part_of'), ['School of Science, Nursing, and Health']);
  assert.ok(targets('program:Computer Science BS', 'part_of').includes('Computer Science (CMPS)'));
  assert.equal(result.report.relationships.requires, 1);
  assert.equal(result.report.relationships.cross_listed, 1);
});

test('the compile makes the departments the catalog names into subjects, places them, and links subjects and programs to them', async () => {
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const schools = (await import('../reference/campus-schools.json')).default as unknown as ReviewedSchools;
  const subjects = (await import('../reference/course-subjects.json')).default;
  const subjectsSource = (await import('../reference/course-subjects.source.json')).default;
  const input = snapshot();
  const course = (code: string, school: string | null, group?: string) => [code, { code, name: code, school, conveningGroups: group ? [group] : [] }];
  const AHE = 'Vallario Sch of Arts, Hum, Edu';
  input.artifacts.courses = Object.fromEntries([
    course('CMPS 147', 'Science, Nursing and Health', 'Computer Science (CMPS)'),
    course('LITR 201', AHE, 'English and Literary Studies (ENLS)'), course('LITR 202', AHE, 'English and Literary Studies (ENLS)'), course('LITR 300', AHE),
    course('THEA 101', AHE, 'Theater and Film (THFL)'), course('FILM 101', AHE, 'Theater and Film (THFL)'),
    course('GEOL 101', 'Science, Nursing and Health', 'Geology (GEOL)'), course('GEOL 102', 'Science, Nursing and Health', 'Environmental Science (ENSC)'),
    course('ENSC 101', 'Science, Nursing and Health', 'Environmental Science (ENSC)'),
  ]);
  const programs = input.artifacts.programs as { schools: { school: string; majors: Record<string, unknown>[] }[] };
  programs.schools[0].majors[0].conveningGroups = ['Computer Science (CMPS)'];
  programs.schools.push({ school: 'School of Science, Nursing, and Health', majors: [
    { name: 'Data Science BS', catalogCode: 'SN-BS-DSCI', catalogUrl: 'https://catalog.ramapo.edu/programs/SN-BS-DSCI', conveningGroups: ['Data Science (DSCI)'] }] });
  programs.schools.push({ school: 'School of Arts, Humanities, and Education', majors: [
    { name: 'Theater and Film BA', catalogCode: 'AH-BA-THFL', catalogUrl: 'https://catalog.ramapo.edu/programs/AH-BA-THFL', conveningGroups: ['Theater and Film (THFL)'] }] });
  input.programs.push({ source_key: 'academic-programs', source_record_key: 'catalog:SN-BS-DSCI', name: 'Data Science BS' },
    { source_key: 'academic-programs', source_record_key: 'catalog:AH-BA-THFL', name: 'Theater and Film BA' });
  const result = compileCampusIdentities(real, input, raw, { campusSchools: schools, courseSubjects: courseSubjectsInput(subjectsSource, subjects) });
  const entities = result.registry.entities;
  const byName = new Map(entities.map(e => [`${e.kind}:${e.name}`, e]));
  const targets = (key: string) => (byName.get(key)?.relationships ?? []).filter(r => r.type === 'part_of')
    .map(r => 'target_entity_id' in r ? entities.find(e => e.id === r.target_entity_id)?.name : undefined);
  // Departments the catalog names are subjects with their code's ID and alias; a listed one nothing names is not.
  for (const [code, name] of [['ENLS', 'English and Literary Studies (ENLS)'], ['THFL', 'Theater and Film (THFL)'], ['DSCI', 'Data Science (DSCI)']]) {
    const department = byName.get(`subject:${name}`);
    assert.deepEqual([department?.id, department?.aliases], [subjectIdentityId(code), [code]], name);
    assert.equal(department?.relationships?.some(r => r.type === 'includes_course'), false);
    assert.equal(result.courseSubjects.subjects.find(s => s.code === code)?.course_count, 0);
  }
  assert.equal(byName.has('subject:Cybersecurity (CYBR)'), false);
  assert.ok(result.report.unresolved.some(u => u.record === 'CYBR' && u.kind === 'no_records'));
  // Subjects named by their code are part of the department that convenes their courses, and of their school.
  assert.deepEqual(targets('subject:LITR'), ['School of Arts, Humanities, and Education', 'English and Literary Studies (ENLS)']);
  assert.deepEqual(targets('subject:THEA'), ['School of Arts, Humanities, and Education', 'Theater and Film (THFL)']);
  assert.deepEqual(targets('subject:FILM'), ['School of Arts, Humanities, and Education', 'Theater and Film (THFL)']);
  // A department is placed by the courses it convenes, or, convening none, by the programs that name it.
  assert.deepEqual(targets('subject:English and Literary Studies (ENLS)'), ['School of Arts, Humanities, and Education']);
  assert.deepEqual(targets('subject:Theater and Film (THFL)'), ['School of Arts, Humanities, and Education']);
  assert.deepEqual(targets('subject:Data Science (DSCI)'), ['School of Science, Nursing, and Health']);
  assert.deepEqual(byName.get('subject:Data Science (DSCI)')?.relationships?.[0].evidence.map(e => `${e.collection}:${e.source_record_key}:${e.field}`), ['programs:catalog:SN-BS-DSCI:school']);
  assert.ok(targets('program:Data Science BS').includes('Data Science (DSCI)'));
  assert.ok(targets('program:Theater and Film BA').includes('Theater and Film (THFL)'));
  // A subject split between groups, and every department with its own courses, is in no other department.
  assert.deepEqual(targets('subject:Geology (GEOL)'), ['School of Science, Nursing, and Health']);
  assert.ok(result.report.unresolved.some(u => u.record === 'GEOL' && /not placed in a second department/.test(u.reason)));
  assert.deepEqual(targets('subject:Computer Science (CMPS)'), ['School of Science, Nursing, and Health']);
  for (const subject of entities.filter(e => e.kind === 'subject')) {
    const departments = (subject.relationships ?? []).filter(r => r.type === 'part_of' && 'target_entity_id' in r && entities.find(e => e.id === r.target_entity_id)?.kind === 'subject');
    assert.ok(departments.length <= 1 && departments.every(r => 'target_entity_id' in r && r.target_entity_id !== subject.id), subject.name);
  }
  // The report counts what the registry holds.
  const count = (type: string) => entities.flatMap(e => e.relationships ?? []).filter(r => r.type === type).length;
  assert.equal(result.report.relationships.part_of, count('part_of'));
  assert.equal(result.report.identities_by_kind.subject, entities.filter(e => e.kind === 'subject').length);
  assert.equal(result.report.linked_records.subjects, result.courseSubjects.subjects.length);
});

test('the compile files each course under the attributes its record prints, and counts them in the report', async () => {
  const { COURSE_CATALOG_URL, courseAttributeId } = await import('./course-attributes');
  const real = (await import('../reference/campus-identities.json')).default as unknown as CampusIdentities;
  const subjects = (await import('../reference/course-subjects.json')).default;
  const subjectsSource = (await import('../reference/course-subjects.source.json')).default;
  const input = snapshot();
  input.artifacts.courses = {
    'CMPS 147': { code: 'CMPS 147', name: 'COMPUTER SCIENCE I', attributes: ['Gen Ed 18-Quantitative Rsng (GEQR)'] },
    'WRIT 101': { code: 'WRIT 101', name: 'COLLEGE WRITING', attributes: ['WRITING INTENSIVE (WRIT)', 'MBA COURSE FOR GRAD FEE ASSESS (MBA)'] },
  };
  const result = compileCampusIdentities(real, input, raw, { courseSubjects: courseSubjectsInput(subjectsSource, subjects),
    collectedAt: { 'academic-programs': '2026-11-03T00:00:00Z' } });
  const entities = result.registry.entities;
  // WRIT stays the Writing subject's code alone; GEQR names nothing else, so it is an alias.
  assert.deepEqual(entities.filter(e => e.kind === 'course_attribute').map(e => [e.id, e.name, e.aliases]), [
    [courseAttributeId('GEQR'), 'Gen Ed 18-Quantitative Rsng (GEQR)', ['GEQR']], [courseAttributeId('WRIT'), 'WRITING INTENSIVE (WRIT)', []]]);
  assert.deepEqual(entities.find(e => e.kind === 'subject' && e.aliases.includes('WRIT'))?.name, 'Writing (WRIT)');
  const writ = entities.find(e => e.kind === 'course' && e.name === 'WRIT 101');
  assert.deepEqual(writ?.relationships?.filter(r => r.type === 'in_category').map(r => 'target_entity_id' in r && r.target_entity_id), [courseAttributeId('WRIT')]);
  assert.deepEqual(result.graphRecords.collections.course_attributes, { source_key: 'academic-programs', collected_at: '2026-11-03T00:00:00Z', rows: [
    { source_record_key: 'GEQR', name: 'Gen Ed 18-Quantitative Rsng (GEQR)', course_count: 1, source_url: COURSE_CATALOG_URL },
    { source_record_key: 'WRIT', name: 'WRITING INTENSIVE (WRIT)', course_count: 1, source_url: COURSE_CATALOG_URL }] });
  // The report counts the new nodes, their records, links and aliases with everything else.
  const { report } = result;
  assert.equal(report.identities_by_kind.course_attribute, 2);
  assert.equal(report.identity_count, Object.values(report.identities_by_kind).reduce((total, count) => total + count, 0));
  assert.equal(report.linked_records.course_attributes, 2);
  assert.equal(report.relationships.in_category, entities.flatMap(e => e.relationships ?? []).filter(r => r.type === 'in_category').length);
  assert.equal(report.relationships.in_category, 2);
  assert.equal(report.alias_sources.length, entities.reduce((total, entity) => total + entity.aliases.length, 0));
  assert.deepEqual(report.alias_sources.find(r => r.alias === 'GEQR')?.sources, [{ basis: 'abbreviation' }]);
  assert.deepEqual(report.unresolved.filter(u => u.collection === 'course_attributes').map(u => [u.record, u.kind]), [['MBA', 'note'], ['WRIT', 'note']]);
});
