import { load } from 'cheerio';
import type { PoolClient } from 'pg';
import { CURRENT_MENU_VENUE_NAME } from './dining-venues';
import profileUrlAliases from '../reference/campus-identity-url-aliases.json';
import siteOwners from '../reference/office-site-owners.json';
import academicSites from '../reference/academic-sites.json';
import policyUnitOwners from '../reference/policy-unit-owners.json';
import catalogPoliciesOwner from '../reference/catalog-policies-owner.json';
import { linkHoursOffices } from './hours-offices';
import { compileArchwayIdentities, linkReviewedArchwayContacts, linkReviewedArchwayGroups, normalizeName, type ArchwayIdentityInputs, type EventOrganizersArtifact, type ReviewedArchwayContact, type ReviewedArchwayGroup } from './archway-identities';
import { validateCampusIdentities, type CampusIdentities, type CampusIdentity, type CampusIdentityLink, type IdentityCollection } from './campus-identities';
import { campusBuildingsArtifact, compileBuildingIdentities, type CampusBuildingsArtifact } from './campus-buildings';
import { compileRouteIdentities } from './campus-routes';
import { siteFolder } from './office-sections';
import { campusSchoolsArtifact, compileSchoolIdentities, type CampusSchoolsArtifact, type ReviewedSchools } from './campus-schools';
import { aliasRecords, applyPublishedAliases, applyReviewedAliases, noteAlias, type AliasLedger, type AliasRecord, type ReviewedAlias } from './identity-aliases';
import { applyBuildingNicknames } from './building-nicknames';
import type { ReviewedBuilding, ReviewedLocation, ReviewedRoom } from './campus-buildings';
import { COURSE_SOURCE_KEY, compileCourseIdentities, type CourseIdentitiesArtifact } from './course-identities';
import { compileSubjectIdentities, courseSubjectsArtifact, type CourseSubjectsArtifact, type CourseSubjectsInput } from './course-subjects';
import { GRADUATION_PLANS_SOURCE_KEY, graduationPlansInput } from './graduation-plans';
import { MAJOR_PAGES_SOURCE_KEY, majorPagesInput } from './major-pages';
import { compileRequirementGroups, linkProgramCourses, type RequirementGroupsArtifact } from './requirement-groups';
import { legacyProgramRecordKey, programRecordKey } from './program-records';
import { compileCalendarIdentities } from './campus-calendar';
import { addGraphRecords, emptyGraphRecords, type GraphRecordsArtifact } from './graph-records';
import { compileMapPlaces, type CampusMapMatches } from './campus-map-places';
import campusMapMatches from '../reference/campus-map-places.json';
import { linkEventOrganizers, linkEventPlaces } from './event-places';
import { linkCourseAttributes } from './course-attributes';
import { linkCourseCrossListings } from './course-cross-listings';
import { linkCourseRequisites } from './course-requisites';
import { linkSubjectSchools } from './subject-schools';
import { linkSubjectDepartments } from './subject-departments';
import { linkProgramDepartments } from './program-departments';
import { linkClubCategories, linkClubPages } from './club-links';
import { compileStops, linkDirectoryPeople, linkHoursDesks, linkReviewedListings, linkRouteOffice, linkTopicOffices, markUnlinked, type ReviewedListings, type ReviewedStandaloneNodes } from './graph-links';
import standaloneNodes from '../reference/standalone-nodes.json';
import reviewedListings from '../reference/reviewed-listings.json';
import { compileOfficeStaff } from './office-staff';
import { linkPeople } from './person-links';
import { compileParkingLots, type ReviewedParking } from './parking-lots';
import parkingLots from '../reference/parking-lots.json';
import atriumMenuBoard from '../reference/atrium-menu-board.json';
import { compileMenuBoard, type ReviewedMenuBoard } from './menu-boards';
import { athleticsCapture, compileAthleticsTeams, type ReviewedAthletics } from './athletics';
import athleticsTeams from '../reference/athletics-teams.json';
import { linkPlaces, type ReviewedPlacements } from './place-links';

type Row = Record<string, unknown>;
export interface IdentitySnapshot {
  campus_contacts: Row[]; campus_hours: Row[]; dining_hours: Row[]; menu_items: Row[]; programs: Row[];
  clubs?: Row[]; events?: Row[];
  /** The published shuttle timetables and their trips; a release without them has no route identities. */
  shuttle_routes?: Row[]; shuttle_trips?: Row[];
  /** Menu files a dining venue publishes (a PDF menu board), one row per file, named by the venue. */
  menu_documents?: Row[];
  /** Which menus each venue's listing names, one row per venue. */
  menu_listings?: Row[];
  /** Reviewed topics (sites with no office behind them), one row per topic, by name. */
  campus_topics?: Row[];
  /** What each shuttle stop is and where to wait, by the stop name timetables use. */
  shuttle_stops?: Row[];
  /** Each captured page of a reviewed office site, by page key, with its site folder. */
  office_sections?: Row[];
  artifacts: Record<string, unknown>;
}
/** What a coverage issue means for lookups: `unlinked_record`, an original record no identity
 * links; `missing_connection`, an identity missing one of its links, relationships or
 * references; `no_records`, a reviewed or listed entry with no record in this release;
 * `note`, a naming or interpretation note. The reason says why. */
export type CoverageKind = 'unlinked_record' | 'missing_connection' | 'no_records' | 'note';
export interface IdentityCoverageIssue { entity?: string; collection: string; record?: string; reason: string; kind: CoverageKind }
export interface IdentityCoverageReport {
  identity_count: number; identities_by_kind: Record<string, number>; linked_records: Record<string, number>;
  relationships: Record<string, number>; unresolved: IdentityCoverageIssue[];
  /** Nodes with no link in or out, each carrying an `unlinked` note; `on_purpose` ones should stay alone. */
  unlinked?: { total: number; on_purpose: number };
  /** Aliases a person approved, kept apart from source-derived evidence. */
  human_reviewed_aliases?: { entity_id: string; entity: string; alias: string; basis: 'human_reviewed'; reviewed_at: string }[];
  /** Every alias in the registry, with the rule and evidence that put it there. */
  alias_sources: AliasRecord[];
}
interface Candidate { collection: IdentityCollection; source: string; key: string; row: Row; anchors: string[] }
export const canonicalProfileUrl = (value: unknown): string => typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
const string = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
const email = (v: unknown): string => string(v).toLowerCase();
export function facultyRecordKey(row: Row): string {
  const url = canonicalProfileUrl(row.profileUrl);
  return `${url}${email(row.email) ? `#email=${email(row.email)}` : `#name=${encodeURIComponent(string(row.name))}`}`;
}
const list = (value: unknown): Row[] => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') as Row[] : [];
export function programArtifactRows(value: unknown): Row[] {
  return list((value as Row)?.schools).flatMap(school => list(school.majors).map(p => ({ ...p, school: school.school, source_record_key: programRecordKey(p, school.school) })));
}
function slug(value: unknown): string { return string(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }

export function identityCandidates(snapshot: IdentitySnapshot): Candidate[] {
  const faculty = list(snapshot.artifacts.faculty);
  const urlCounts = new Map<string, number>();
  const emailCounts = new Map<string, number>();
  for (const row of faculty) {
    const url = canonicalProfileUrl(row.profileUrl); if (url) urlCounts.set(url, (urlCounts.get(url) || 0) + 1);
    const e = email(row.email); if (e) emailCounts.set(e, (emailCounts.get(e) || 0) + 1);
  }
  const personAnchors = (row: Row): string[] => [
    ...(email(row.email) && emailCounts.get(email(row.email)) === 1 ? [`email:${email(row.email)}`] : []),
    ...(urlCounts.get(canonicalProfileUrl(row.profileUrl)) === 1 ? [`url:${canonicalProfileUrl(row.profileUrl)}`] : []),
  ];
  const result: Candidate[] = faculty.map(row => ({ collection: 'faculty', source: 'faculty', key: facultyRecordKey(row), row, anchors: personAnchors(row) }));
  // A faculty contact is derived by the publisher from this precise original
  // profile row. Matching the derivation key plus email is provenance, not a
  // runtime name guess; conflicts on other fields remain in their source rows.
  for (const row of snapshot.campus_contacts) {
    const source = string(row.source_key);
    const originals = source === 'faculty' ? faculty.filter(f =>
      row.source_record_key === `faculty:${slug(f.name)}:${slug(f.school) || 'unknown-school'}` &&
      (!email(row.email) || !email(f.email) || email(row.email) === email(f.email))
    ) : [];
    result.push({ collection: 'contacts', source, key: string(row.source_record_key), row,
      anchors: source === 'faculty' && originals.length === 1 ? personAnchors(originals[0]) : [
        `key:${row.source_record_key}`,
        ...(email(row.email) && snapshot.campus_contacts.filter(c => c.source_key === source && email(c.email) === email(row.email)).length === 1 ? [`email:${email(row.email)}`] : []),
      ] });
  }
  for (const [collection, rows] of [['campus_hours', snapshot.campus_hours], ['dining_hours', snapshot.dining_hours], ['menu', snapshot.menu_items], ['menu_documents', snapshot.menu_documents ?? []], ['menu_listings', snapshot.menu_listings ?? []], ['campus_topics', snapshot.campus_topics ?? []], ['programs', snapshot.programs]] as const) {
    for (const row of rows) result.push({ collection, source: string(row.source_key), key: string(row.source_record_key), row, anchors: [] });
  }
  const programs = programArtifactRows(snapshot.artifacts.programs);
  for (const candidate of result.filter(r => r.collection === 'programs')) {
    const artifacts = programs.filter(p => p.source_record_key === candidate.key || legacyProgramRecordKey(p, p.school) === candidate.key);
    // Preserve historical display keys only when unique. New publication keys
    // carry the catalog code and distinguish same-name degree paths.
    if (artifacts.length === 1) candidate.row = { ...candidate.row, ...artifacts[0] };
  }
  return result;
}
function matches(candidate: Candidate, link: CampusIdentityLink): boolean {
  if (candidate.collection !== link.collection || candidate.source !== link.source_key) return false;
  const selector = link.selector;
  if (!selector) return link.source_record_keys.includes(candidate.key);
  switch (selector.field) {
    case 'faculty_identity': case 'contact_identity': return selector.values.some(value => candidate.anchors.includes(value));
    case 'name': return selector.values.includes(string(candidate.row.name));
    case 'catalog_code': return selector.values.includes(string(candidate.row.catalogCode));
    case 'menu_venue': return candidate.collection === 'menu' && selector.values.includes(CURRENT_MENU_VENUE_NAME);
  }
}
/** rJQmj is the catalog's Convener field, distinct from xiQxl Program Faculty.
 * The reviewed field mapping is documented in docs/campus-identities.md. Never
 * scan other custom fields or accept the old first-faculty fallback as evidence.
 */
const CATALOG_PERSON_FIELDS = ['rJQmj', 'xiQxl'] as const;
export const explicitCatalogConveners = (raw: unknown) => explicitCatalogProfileLinks(raw, 'rJQmj');
export const explicitCatalogProgramFaculty = (raw: unknown) => explicitCatalogProfileLinks(raw, 'xiQxl');
function explicitCatalogProfileLinks(raw: unknown, field: typeof CATALOG_PERSON_FIELDS[number]): Map<string, { profileUrl: string; name: string }[]> {
  const result = new Map<string, { profileUrl: string; name: string }[]>();
  for (const program of list((raw as Row)?.programs)) {
    const value = (program.customFields as Row)?.[field];
    if (typeof value !== 'string') continue;
    const $ = load(value); const found: { profileUrl: string; name: string }[] = [];
    $('a[href]').each((_, element) => {
      const href = $(element).attr('href') || '';
      try {
        const url = new URL(href, 'https://www.ramapo.edu');
        if (url.hostname !== 'www.ramapo.edu' || !url.pathname.includes('/faculty/')) return;
        const profileUrl = canonicalProfileUrl(url.toString());
        if (!found.some(p => p.profileUrl === profileUrl)) found.push({ profileUrl, name: $(element).text().trim() });
      } catch { /* Unsupported URLs do not establish a person relationship. */ }
    });
    result.set(string(program.code), found);
  }
  return result;
}
export function catalogConvenersArtifact(raw: unknown): Record<string, unknown> {
  const capture = raw as Row | undefined;
  return {
    collected_at: string(capture?.scrapedAt) || null,
    source_url: 'https://app.coursedog.com/api/v1/cm/ramapo_banner_ethos/programs/search/%24filters',
    programs: list(capture?.programs).flatMap(program => {
      // Only the reviewed person fields, verbatim; other custom fields are not evidence.
      const fields = program.customFields as Row | undefined;
      const customFields = Object.fromEntries(CATALOG_PERSON_FIELDS.flatMap(field => typeof fields?.[field] === 'string' ? [[field, fields[field]]] : []));
      return Object.keys(customFields).length ? [{ catalogCode: string(program.code), catalogUrl: `https://catalog.ramapo.edu/programs/${program.code}`, customFields }] : [];
    }),
  };
}
/** Compile a curated map against exactly the candidate release, never a stale
 * export. Selectors remain in Git; consumers receive concrete record references.
 * A lost selector is reported, not replaced by a similarity/phone-number guess.
 */
export interface CompiledIdentityArtifacts {
  registry: CampusIdentities; report: IdentityCoverageReport; eventOrganizers: EventOrganizersArtifact;
  courseIdentities: CourseIdentitiesArtifact; requirementGroups: RequirementGroupsArtifact;
  campusBuildings: CampusBuildingsArtifact; campusSchools: CampusSchoolsArtifact; courseSubjects: CourseSubjectsArtifact;
  /** Records of the kinds stored in the generic graph-records artifact. */
  graphRecords: GraphRecordsArtifact;
}
/** Inputs outside the release snapshot: Archway captures, the committed campus map, the reviewed schools and the catalog's subject list. */
export interface IdentityInputs extends ArchwayIdentityInputs {
  campusMap?: unknown; campusSchools?: ReviewedSchools; courseSubjects?: CourseSubjectsInput;
  identityReviews?: { aliases?: ReviewedAlias[]; buildings?: ReviewedBuilding[]; locations?: ReviewedLocation[]; rooms?: ReviewedRoom[]; archway_groups?: ReviewedArchwayGroup[]; archway_contacts?: ReviewedArchwayContact[] };
  /** The published graduation plans artifact, whose plans name their programs' catalog codes. */
  graduationPlans?: unknown;
  /** The published program pages artifact, whose pages name their own programs' catalog codes. */
  majorPages?: unknown;
  /** The athletics collectors' captures (data/raw/athletics-*.raw.json); absent before the first collection. */
  athleticsSchedules?: unknown; athleticsCoaches?: unknown;
  /** When each source was collected (source key -> ISO time), for the graph records' own dates. */
  collectedAt?: Record<string, string>;
  /** The reviewed site owners whose evidence held in this capture (checkSiteOwners); absent, every
   * owner in office-site-owners.json is linked. */
  siteOwners?: ReadonlyArray<{ folder: string; owner: string }>;
}
export function compileCampusIdentities(seed: CampusIdentities, snapshot: IdentitySnapshot, rawPrograms?: unknown, inputs: IdentityInputs = {}): CompiledIdentityArtifacts {
  validateCampusIdentities(seed);
  const candidates = identityCandidates(snapshot);
  const unresolved: IdentityCoverageIssue[] = [];
  const entities: CampusIdentity[] = [];
  const owners = new Map<string, string>();
  // Names a reviewed place already answers to, including the department its own
  // contact record publishes (the Library's is "Potter Library"). An Archway group
  // with one of these names needs a reviewed link rather than a second identity.
  const reserved = new Set<string>();
  const ledger: AliasLedger = new Map();
  for (const entity of seed.entities) {
    const links: CampusIdentityLink[] = [];
    const displayNames = new Set(entity.aliases);
    for (const alias of entity.aliases) noteAlias(ledger, entity.id, alias, { basis: 'identity_map' });
    for (const link of entity.links) {
      const found = candidates.filter(candidate => matches(candidate, link));
      if (link.selector && ['faculty_identity', 'contact_identity'].includes(link.selector.field) && new Set(found.map(row => row.key)).size > 1) {
        unresolved.push({ entity: entity.name, collection: link.collection, reason: 'Identity anchors resolve to multiple distinct subjects (for example a reused email and retained profile URL); no link is approved.', kind: 'missing_connection' });
        continue;
      }
      if (!found.length) {
        unresolved.push({ entity: entity.name, collection: link.collection, reason: 'No current source row satisfies the reviewed selector. The seed is retained, but an identity is published only if another verified record link resolves.', kind: 'no_records' });
        continue;
      }
      if (!link.selector) for (const key of link.source_record_keys) if (!found.some(c => c.key === key)) {
        unresolved.push({ entity: entity.name, collection: link.collection, record: key, reason: 'Broken original record link in this release.', kind: 'no_records' });
      }
      for (const row of found) {
        const key = `${row.collection}:${row.source}:${row.key}`;
        if (owners.has(key) && owners.get(key) !== entity.id) throw new Error(`Conflicting identity ownership of ${key}.`);
        owners.set(key, entity.id);
        // A schedule's name ("Counseling Center (Summer)") names a timetable, not the place.
        if (!['menu', 'campus_hours'].includes(row.collection) && string(row.row.name) !== entity.name && string(row.row.name)) {
          displayNames.add(string(row.row.name));
          noteAlias(ledger, entity.id, string(row.row.name), { basis: 'record_name', evidence: { collection: row.collection, source_key: row.source, source_record_key: row.key, field: 'name' } });
        }
        if (row.collection === 'contacts' && ['office', 'facility', 'venue'].includes(entity.kind) && string(row.row.department)) reserved.add(normalizeName(string(row.row.department)));
      }
      links.push({ collection: link.collection, source_key: link.source_key, source_record_keys: [...new Set(found.map(r => r.key))].sort() });
    }
    if (links.length) entities.push({ id: entity.id, kind: entity.kind, name: entity.name, aliases: [...displayNames].slice(0, 32), links });
  }
  // Records that name their programs by catalog code: a recommended graduation plan names its
  // major's code, and a public program page the codes it links as its own. A program links
  // every record that names one of its own catalog codes, and a record no program takes is
  // reported. The publisher passes what it publishes; an offline compile reads the release's own.
  const artifacts = snapshot.artifacts as Record<string, unknown> | undefined;
  // A linked program record's catalog code, which older releases do not carry in its key.
  const programCodes = new Map(candidates.filter(candidate => candidate.collection === 'programs')
    .map(candidate => [candidate.key, string(candidate.row.catalogCode)]));
  const linkByCatalogCode = (collection: IdentityCollection, sourceKey: string,
    records: Array<{ id: string; programCodes: string[]; limitations: string[] }>, noun: string, unlinked: string) => {
    const byCode = new Map<string, string[]>();
    for (const record of records) for (const code of record.programCodes) byCode.set(code, [...(byCode.get(code) ?? []), record.id]);
    const linked = new Set<string>();
    for (const entity of entities.filter(candidate => candidate.kind === 'program')) {
      const codes = entity.links.filter(link => link.collection === 'programs').flatMap(link => link.source_record_keys)
        .map(key => programCodes.get(key)).filter((code): code is string => Boolean(code));
      const ids = [...new Set(codes.flatMap(code => byCode.get(code) ?? []))].sort();
      if (!ids.length) continue;
      entity.links.push({ collection, source_key: sourceKey, source_record_keys: ids });
      for (const id of ids) linked.add(id);
    }
    for (const record of records.filter(candidate => !linked.has(candidate.id))) {
      unresolved.push({ collection, record: record.id, reason: record.programCodes.length
        ? `No program identity has the catalog code ${record.programCodes.join(', ')} this ${noun} names.`
        : record.limitations.join(' ') || unlinked, kind: 'unlinked_record' });
    }
  };
  linkByCatalogCode('graduation_plans', GRADUATION_PLANS_SOURCE_KEY,
    graduationPlansInput(inputs.graduationPlans ?? artifacts?.['graduation-plans']), 'plan',
    'The plan index links this plan to no catalog program.');
  linkByCatalogCode('major_pages', MAJOR_PAGES_SOURCE_KEY,
    majorPagesInput(inputs.majorPages ?? artifacts?.['major-pages']), 'page',
    'The page links no catalog program of its own.');
  const registry: CampusIdentities = { schema_version: 1, entities };
  const courses = snapshot.artifacts.courses as Record<string, unknown> || {};
  const facultyByKey = new Map(candidates.filter(c => c.collection === 'faculty').map(c => [c.key, c]));
  const personByUrl = new Map<string, Set<string>>();
  for (const entity of entities.filter(e => e.kind === 'person')) {
    for (const key of entity.links.filter(l => l.collection === 'faculty').flatMap(l => l.source_record_keys)) {
      const faculty = facultyByKey.get(key); if (!faculty) continue;
      const url = canonicalProfileUrl(faculty.row.profileUrl);
      const ids = personByUrl.get(url) || new Set<string>(); ids.add(entity.id); personByUrl.set(url, ids);
      for (const course of listStrings(faculty.row.courses)) {
        const codes = [...course.matchAll(/\b([A-Z]{3,5})\s*-?\s*(\d{3})\b/g)].map(m => `${m[1]} ${m[2]}`);
        if (!codes.length) {
          unresolved.push({ entity: entity.name, collection: 'courses', record: course, reason: 'Undated profile course title has no explicit catalog code; title similarity does not establish a catalog link.', kind: 'missing_connection' });
        }
        for (const code of codes) {
          if (!(code in courses)) {
            unresolved.push({ entity: entity.name, collection: 'courses', record: course, reason: `Explicit code ${code} is absent from this release catalog.`, kind: 'missing_connection' }); continue;
          }
          entity.relationships ||= [];
          if (entity.relationships.some(r => r.type === 'profile_course' && r.target_record.source_record_key === code)) continue;
          entity.relationships.push({ type: 'profile_course', target_record: { collection: 'courses', source_key: 'academic-programs', source_record_key: code }, evidence: [{ collection: 'faculty', source_key: 'faculty', source_record_key: key, field: 'courses', source_url: string(faculty.row.profileUrl) }] });
        }
      }
    }
  }
  const conveners = explicitCatalogConveners(rawPrograms);
  const programFaculty = explicitCatalogProgramFaculty(rawPrograms);
  const reviewedUrl = (url: string) => profileUrlAliases.aliases.find(alias => alias.from === url)?.to || url;
  const programCandidates = candidates.filter(c => c.collection === 'programs');
  for (const entity of entities.filter(e => e.kind === 'program')) {
    for (const key of entity.links.filter(l => l.collection === 'programs').flatMap(l => l.source_record_keys)) {
      const candidate = programCandidates.find(p => p.key === key); if (!candidate) continue;
      const code = string(candidate.row.catalogCode); const explicit = conveners.get(code) || [];
      const sourceUrl = string(candidate.row.catalogUrl) || `https://catalog.ramapo.edu/programs/${code}`;
      if (!explicit.length) unresolved.push({ entity: entity.name, collection: 'programs', record: key, reason: 'No explicit catalog Convener-field profile link; normalized convener may be a legacy first-faculty fallback and is not approved.', kind: 'missing_connection' });
      for (const convener of explicit) {
        const ids = personByUrl.get(reviewedUrl(convener.profileUrl));
        if (ids?.size !== 1) {
          unresolved.push({ entity: entity.name, collection: 'programs', record: key, reason: `Explicit convener profile URL ${convener.profileUrl} resolves to ${ids?.size || 0} person identities.`, kind: 'missing_connection' }); continue;
        }
        entity.relationships ||= [];
        entity.relationships.push({ type: 'convener', target_entity_id: [...ids][0], evidence: [{ collection: 'programs', source_key: 'academic-programs', source_record_key: key, field: 'customFields.rJQmj', source_url: sourceUrl }] });
      }
      // The published faculty array mixes these fields with name matches and a scraper
      // fallback; only the explicit Program Faculty field is evidence of a listing.
      const listed = programFaculty.get(code) || [];
      if (!listed.length) unresolved.push({ entity: entity.name, collection: 'programs', record: key, reason: 'No explicit catalog Program Faculty-field profile link.', kind: 'missing_connection' });
      for (const person of listed) {
        const ids = personByUrl.get(reviewedUrl(person.profileUrl));
        if (ids?.size !== 1) {
          unresolved.push({ entity: entity.name, collection: 'programs', record: key, reason: `Explicit Program Faculty profile URL ${person.profileUrl} resolves to ${ids?.size || 0} person identities.`, kind: 'missing_connection' }); continue;
        }
        const target = [...ids][0];
        entity.relationships ||= [];
        // An old and a current URL for one person are one listing.
        if (entity.relationships.some(r => r.type === 'listed_faculty' && r.target_entity_id === target)) continue;
        entity.relationships.push({ type: 'listed_faculty', target_entity_id: target, evidence: [{ collection: 'programs', source_key: 'academic-programs', source_record_key: key, field: 'customFields.xiQxl', source_url: sourceUrl }] });
      }
    }
  }
  for (const candidate of candidates) if (!owners.has(`${candidate.collection}:${candidate.source}:${candidate.key}`)) {
    unresolved.push({ collection: candidate.collection, record: candidate.key, reason: 'No reviewed persistent identity selector covers this original record; existing search remains available.', kind: 'unlinked_record' });
  }
  const recordRows = new Map(candidates.map(c => [`${c.collection}:${c.source}:${c.key}`, c.row]));
  const schools = compileSchoolIdentities(entities, recordRows, snapshot.clubs || [], inputs.campusSchools, ledger);
  entities.push(...schools.schools);
  unresolved.push(...schools.unresolved);
  for (const name of entities.flatMap(entity => [entity.name, ...entity.aliases])) reserved.add(normalizeName(name));
  const offices = linkReviewedArchwayGroups(entities, snapshot.clubs || [], inputs.identityReviews?.archway_groups ?? [], schools.ownedClubs);
  unresolved.push(...offices.unresolved);
  // Each owned group by the identity whose clubs link lists it: a school, or an office a review gave its page.
  const ownedKeys = new Set([...schools.ownedClubs, ...offices.owned]);
  const owned = new Map(entities.flatMap(entity => entity.links.filter(link => link.collection === 'clubs')
    .flatMap(link => link.source_record_keys.filter(key => ownedKeys.has(key)).map(key => [key, entity.id] as const))));
  const archway = compileArchwayIdentities(snapshot, inputs, reserved, owned, ledger);
  entities.push(...archway.entities);
  unresolved.push(...archway.unresolved);
  // Reviewed contacts of Archway groups' own desks join those groups' identities; they
  // were reported unlinked above only because no seed identity claims them.
  const directoryContacts = new Map(candidates.filter(c => c.collection === 'contacts' && c.source === 'campus-directory').map(c => [c.key, c.row]));
  const archwayContacts = linkReviewedArchwayContacts(archway.entities, directoryContacts, inputs.identityReviews?.archway_contacts ?? [],
    new Set([...owners.keys()].filter(key => key.startsWith('contacts:campus-directory:')).map(key => key.slice('contacts:campus-directory:'.length))),
    snapshot.campus_hours);
  for (let index = unresolved.length - 1; index >= 0; index--) {
    const issue = unresolved[index];
    if (issue.kind === 'unlinked_record' && issue.collection === 'contacts' && archwayContacts.linked.has(issue.record ?? '')) unresolved.splice(index, 1);
  }
  unresolved.push(...archwayContacts.unresolved);
  const campusBuildings = campusBuildingsArtifact(inputs.campusMap, inputs.identityReviews?.buildings, inputs.identityReviews?.locations, inputs.identityReviews?.rooms);
  const contactRows = new Map(candidates.filter(c => c.collection === 'contacts').map(c => [`${c.source}:${c.key}`, c.row]));
  const places = compileBuildingIdentities(campusBuildings, entities, contactRows);
  entities.push(...places.buildings);
  unresolved.push(...places.unresolved);
  const shuttle = compileRouteIdentities(snapshot.shuttle_routes ?? [], snapshot.shuttle_trips ?? [], snapshot.shuttle_stops ?? []);
  entities.push(...shuttle.routes);
  unresolved.push(...shuttle.unresolved);
  // This release's program records with their catalog fields (the Convening Group among them).
  const programRows = candidates.filter(c => c.collection === 'programs').map(c => ({ ...c.row, source_key: c.source, source_record_key: c.key }));
  // Subjects, and the listed departments with no course of their own that the catalog names as a convening group (course-subjects.ts).
  const subjects = courseSubjectsArtifact(snapshot.artifacts.courses, inputs.courseSubjects, programRows);
  entities.push(...compileSubjectIdentities(subjects.artifact, snapshot.artifacts.courses, ledger));
  unresolved.push(...subjects.unresolved);
  // Each subject in the one school its catalog courses are filed under, a department with no courses
  // of its own by the courses it convenes or the programs that name it (subject-schools.ts).
  unresolved.push(...linkSubjectSchools(entities, snapshot.artifacts.courses, inputs.campusSchools, programRows).unresolved);
  // Each subject named by its code in the department that convenes all of its courses (subject-departments.ts).
  unresolved.push(...linkSubjectDepartments(entities, snapshot.artifacts.courses).unresolved);
  // Each program in the department that convenes it, by its catalog Convening Group (program-departments.ts).
  unresolved.push(...linkProgramDepartments(entities, programRows).unresolved);
  // Kinds whose records live in the generic graph-records artifact (graph-records.ts).
  const graphRecords = emptyGraphRecords();
  const calendar = compileCalendarIdentities(snapshot.artifacts.calendar, inputs.collectedAt?.['academic-calendar']);
  entities.push(...calendar.entities);
  unresolved.push(...calendar.unresolved);
  addGraphRecords(graphRecords, 'terms', calendar.terms);
  addGraphRecords(graphRecords, 'calendar_dates', calendar.dates);
  applyPublishedAliases(entities, recordRows, ledger);
  const reviewedAliases = applyReviewedAliases(entities, inputs.identityReviews?.aliases ?? [], ledger);
  unresolved.push(...reviewedAliases.unresolved);
  // The campus map's search names as building nicknames ("gym", "d wing"), where they name nothing else.
  unresolved.push(...applyBuildingNicknames(entities, campusBuildings, inputs.campusMap, ledger).unresolved);
  // Every place the campus map lists in a building, placed there: the node the registry has for
  // it, or a facility node of its own. Run after aliases, which the same-name match reads.
  const mapPlaces = compileMapPlaces(inputs.campusMap, campusBuildings, entities, campusMapMatches as CampusMapMatches, inputs.collectedAt?.['campus-map'] ?? campusBuildings.map_generated_at ?? '');
  entities.push(...mapPlaces.entities);
  unresolved.push(...mapPlaces.unresolved);
  addGraphRecords(graphRecords, 'buildings', mapPlaces.buildings);
  addGraphRecords(graphRecords, 'map_places', mapPlaces.places);
  // Where each event is held, from its listing's location: a map place, or a building by room or name.
  unresolved.push(...linkEventPlaces(entities, snapshot.events ?? [], campusBuildings, list((snapshot.artifacts as Record<string, unknown> | undefined)?.events), snapshot.office_sections ?? []).unresolved);
  // Who hosts an event Archway gives no organizer group ID for: the one node named like its organizer.
  linkEventOrganizers(entities, snapshot.events ?? []);
  // Topics to the offices their rows name, and shuttle stops as nodes routes stop at.
  linkTopicOffices(entities, snapshot.campus_topics ?? []);
  const stops = compileStops(entities, snapshot.shuttle_stops ?? [], campusBuildings, inputs.campusMap, inputs.collectedAt?.transportation, ledger);
  entities.push(...stops.entities);
  addGraphRecords(graphRecords, 'stops', stops.records);
  // What each office's own site says: an office, venue, facility or Archway group (a center, a
  // club run as an office) links every captured page of the folder its reviewed website names (its
  // contact's evidence.website.url on www.ramapo.edu). Run once every identity is in the registry.
  // Two offices that share a site both link its pages; a site no office names links to none.
  const siteContactRows = new Map(candidates.filter(candidate => candidate.collection === 'contacts')
    .map(candidate => [`${candidate.source}:${candidate.key}`, candidate.row]));
  // A page is named by its source and record key: office pages and catalog policies share the table.
  const pagesByFolder = new Map<string, string[]>();
  const pageSource = new Map<string, string>();
  // A college policy page links to the office its Responsible Unit names (policy-unit-owners.json).
  const policyPages = new Map<string, string[]>();
  const unitOwners = (policyUnitOwners as { units: Record<string, string> }).units;
  for (const row of snapshot.office_sections ?? []) {
    const folder = string(row.site_folder);
    pagesByFolder.set(folder, [...pagesByFolder.get(folder) ?? [], string(row.source_record_key)]);
    pageSource.set(string(row.source_record_key), string(row.source_key) || 'office-pages');
    const unit = folder === 'policies' ? responsibleUnit(row.sections) ?? '' : '';
    const owner = unit ? unitOwners[unit] ?? unitOwners[unit.replace(/\s+Department$/, '')] : undefined;
    if (owner) policyPages.set(owner, [...policyPages.get(owner) ?? [], string(row.source_record_key)]);
  }
  // A site no website claim names is linked to the office its own pages name (office-site-owners.json).
  const ownedFolders = new Map<string, string[]>();
  for (const site of inputs.siteOwners ?? (siteOwners as { sites: Array<{ folder: string; owner: string }> }).sites) {
    ownedFolders.set(site.owner, [...ownedFolders.get(site.owner) ?? [], site.folder]);
  }
  // The catalog's academic policies belong to the office its index names (catalog-policies-owner.json).
  const catalog = catalogPoliciesOwner as { owner: string; folder: string };
  ownedFolders.set(catalog.owner, [...ownedFolders.get(catalog.owner) ?? [], catalog.folder]);
  const linkable = entities.filter(candidate => ['office', 'venue', 'facility', 'organization', 'club'].includes(candidate.kind));
  const websites = new Map(linkable.map(entity => [entity.id, entity.links.filter(link => link.collection === 'contacts')
    .flatMap(link => link.source_record_keys.map(key => siteContactRows.get(`${link.source_key}:${key}`)))
    .map(row => reviewedWebsite(row)).filter((site): site is { folder: string; path: string } => Boolean(site))]));
  // An office whose website is a page inside a site (the ID Card Room's /publicsafety/id-cards/,
  // Transportation Services' /about/transportation-services/) links only the pages under its own
  // address; a whole site is an office's only when its website is the site itself or a reviewed
  // site owner says so (office-site-owners.json).
  for (const entity of linkable) {
    const scoped = (websites.get(entity.id) ?? []).flatMap(site =>
      (pagesByFolder.get(site.folder) ?? []).filter(key => site.path === `/${site.folder}/`
        || key.slice(key.indexOf('/')).toLowerCase().startsWith(site.path)));
    const keys = [...new Set([...scoped,
      ...(ownedFolders.get(entity.name) ?? []).flatMap(folder => pagesByFolder.get(folder) ?? []),
      ...policyPages.get(entity.name) ?? []])].sort();
    for (const source of [...new Set(keys.map(key => pageSource.get(key) ?? 'office-pages'))].sort()) {
      entity.links.push({ collection: 'office_sections', source_key: source,
        source_record_keys: keys.filter(key => (pageSource.get(key) ?? 'office-pages') === source) });
    }
  }
  // A current topic (a site with no office behind it, campus-topics.json) links the captured pages
  // of its own site that no office links: the Scholarships FAQ and award pages, the Summer Session
  // policies, the parents' guide. Without it those pages were linked to nothing and never read.
  const claimed = new Set(linkable.flatMap(entity => entity.links
    .filter(link => link.collection === 'office_sections').flatMap(link => link.source_record_keys)));
  const topicRows = new Map((snapshot.campus_topics ?? []).map(row => [string(row.source_record_key), row]));
  for (const topic of entities.filter(entity => entity.kind === 'topic')) {
    const row = topic.links.filter(link => link.collection === 'campus_topics')
      .flatMap(link => link.source_record_keys).map(key => topicRows.get(key)).find(Boolean);
    const folder = row && string(row.status) === 'current' && typeof row.url === 'string' ? siteFolder(row.url) : null;
    const keys = (folder ? pagesByFolder.get(folder) ?? [] : []).filter(key => !claimed.has(key)).sort();
    for (const source of [...new Set(keys.map(key => pageSource.get(key) ?? 'office-pages'))].sort()) {
      topic.links.push({ collection: 'office_sections', source_key: source,
        source_record_keys: keys.filter(key => (pageSource.get(key) ?? 'office-pages') === source) });
    }
  }
  // How many school and program site pages an office or topic owns (11-18, blind-miss step 7):
  // a page no node links is published but never read.
  const linkedPages = new Set(entities.flatMap(entity => entity.links
    .filter(link => link.collection === 'office_sections').flatMap(link => link.source_record_keys)));
  const academicFolders = (academicSites as { sites: Array<{ folder: string }> }).sites.map(site => site.folder);
  const unowned = academicFolders.map(folder => [folder, (pagesByFolder.get(folder) ?? []).filter(key => !linkedPages.has(key)).length] as const);
  const schoolPages = academicFolders.reduce((n, folder) => n + (pagesByFolder.get(folder)?.length ?? 0), 0);
  console.log(`School and program site pages with an owner: ${schoolPages - unowned.reduce((n, [, k]) => n + k, 0)} of ${schoolPages}`
    + `; none for ${unowned.filter(([, k]) => k).map(([folder, k]) => `${folder} (${k})`).join(', ') || 'no folder'}.`);
  // Clubs: the directory category Archway files each under, and the ramapo.edu club directory's
  // pages (who lists the club, and whether the page says it is inactive).
  const clubCategories = linkClubCategories(entities, snapshot.clubs ?? [], inputs.collectedAt?.['archway-clubs']);
  entities.push(...clubCategories.entities);
  addGraphRecords(graphRecords, 'club_categories', clubCategories.records);
  const clubPages = linkClubPages(entities, snapshot.office_sections ?? [], snapshot.clubs ?? [], list(snapshot.artifacts.clubs));
  entities.push(...clubPages.entities);
  unresolved.push(...clubPages.unresolved);
  // Nodes only another office's page knows: a desk known by that office's hours page, a person the
  // directory files under an office, each shuttle route under the office that publishes its
  // timetable, and the reviewed listings of one office's page naming another (reviewed-listings.json).
  // Hours no node holds take the office name their own page gives them (hours-offices.ts).
  linkHoursOffices(entities, snapshot.campus_hours ?? [], unresolved);
  linkHoursDesks(entities, snapshot.campus_hours ?? []);
  linkDirectoryPeople(entities, candidates.filter(c => c.collection === 'contacts').map(c => ({ ...c.row, source_key: c.source, source_record_key: c.key })));
  linkRouteOffice(entities);
  // Archway groups whose website is a page of one office's site, map facilities whose map entry gives
  // an office's site, and reviewed room placements (place-links.ts).
  unresolved.push(...linkPlaces(entities, snapshot.clubs ?? [], siteContactRows, snapshot.office_sections ?? [], reviewedListings as ReviewedPlacements, campusBuildings,
    mapPlaces.places.rows).unresolved);
  unresolved.push(...linkReviewedListings(entities, snapshot.office_sections ?? [], reviewedListings as ReviewedListings).unresolved);
  // Office staff: the people each office's own pages list beside their own address, listed_by it.
  const staff = compileOfficeStaff(entities, snapshot.office_sections ?? [], inputs.collectedAt?.['office-pages'], ledger);
  entities.push(...staff.entities);
  addGraphRecords(graphRecords, 'staff', staff.records);
  // People's departments, listings and rooms (person-links.ts); after the staff block, so staff are placed too.
  unresolved.push(...linkPeople(entities, recordRows, snapshot.office_sections ?? [], campusBuildings, inputs.courseSubjects?.subjects).unresolved);
  // Parking lots, from the reviewed list of what the Public Safety parking pages say (parking-lots.json).
  const parking = compileParkingLots(entities, snapshot.office_sections ?? [], parkingLots as ReviewedParking, campusBuildings, inputs.collectedAt?.['office-pages'], ledger);
  entities.push(...parking.entities);
  unresolved.push(...parking.unresolved);
  addGraphRecords(graphRecords, 'parking_lots', parking.records);
  // The Atrium's menu board items, while the dining site still links the file they were read from.
  const atrium = compileMenuBoard(entities, snapshot.menu_documents ?? [], atriumMenuBoard as ReviewedMenuBoard, inputs.collectedAt?.dining);
  unresolved.push(...atrium.unresolved);
  addGraphRecords(graphRecords, 'menu_board_items', atrium.records);
  // Varsity teams, from the athletics site's schedule and coaches pages (athletics-teams.json).
  const teams = compileAthleticsTeams(entities, athleticsCapture(inputs.athleticsSchedules), athleticsCapture(inputs.athleticsCoaches),
    athleticsTeams as ReviewedAthletics, campusBuildings);
  entities.push(...teams.entities);
  unresolved.push(...teams.unresolved);
  addGraphRecords(graphRecords, 'teams', teams.records);
  validateCampusIdentities(registry);
  unresolved.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const report: IdentityCoverageReport = { identity_count: entities.length, identities_by_kind: {}, linked_records: {}, relationships: {}, unresolved, alias_sources: aliasRecords(entities, ledger) };
  if (reviewedAliases.applied.length) report.human_reviewed_aliases = reviewedAliases.applied;
  for (const entity of entities) {
    report.identities_by_kind[entity.kind] = (report.identities_by_kind[entity.kind] || 0) + 1;
    for (const link of entity.links) report.linked_records[link.collection] = (report.linked_records[link.collection] || 0) + link.source_record_keys.length;
    for (const relation of entity.relationships || []) report.relationships[relation.type] = (report.relationships[relation.type] || 0) + 1;
  }
  const courseIdentities = compileCourseIdentities(snapshot.artifacts.courses);
  const requirementGroups = compileRequirementGroups(snapshot.artifacts.programs, registry, courseIdentities);
  // A program links the requirement groups the catalog lists for it, in section order, so its
  // requirements are read through its own identity, never matched by name.
  const groupsOf = new Map<string, string[]>();
  for (const edge of requirementGroups.edges.filter(edge => edge.type === 'requirement_group')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    if (!('entity_id' in edge.source) || !('record_id' in edge.target)) continue;
    const ids = groupsOf.get(edge.source.entity_id) ?? [];
    if (!ids.includes(edge.target.record_id)) ids.push(edge.target.record_id);
    groupsOf.set(edge.source.entity_id, ids);
  }
  // Each catalog course is an identity of its own, linked to its course record by its catalog code
  // (the id the course-identities artifact publishes), so a course is read through its identity.
  for (const course of courseIdentities.courses) {
    entities.push({ id: course.id, kind: 'course', name: course.source_record_key, aliases: [],
      links: [{ collection: 'courses', source_key: course.source_key, source_record_keys: [course.source_record_key] }] });
  }
  // Each course to the courses its own catalog requisites name (course-requisites.ts), to the
  // courses its description says it is cross-listed with (course-cross-listings.ts) and in the
  // attributes its record prints (course-attributes.ts), counted in the report with the links
  // made before the course identities existed.
  const requisites = linkCourseRequisites(entities, snapshot.artifacts.courses);
  const crossListings = linkCourseCrossListings(entities, snapshot.artifacts.courses);
  const attributes = linkCourseAttributes(entities, snapshot.artifacts.courses, inputs.collectedAt?.[COURSE_SOURCE_KEY], ledger);
  entities.push(...attributes.entities);
  addGraphRecords(graphRecords, 'course_attributes', attributes.records);
  for (const entity of entities.filter(e => e.kind === 'course')) {
    for (const relation of entity.relationships ?? []) report.relationships[relation.type] = (report.relationships[relation.type] || 0) + 1;
  }
  // The attribute nodes are identities like the ones counted above, with their aliases' sources.
  for (const entity of attributes.entities) {
    report.identity_count++;
    report.identities_by_kind[entity.kind] = (report.identities_by_kind[entity.kind] || 0) + 1;
    for (const link of entity.links) report.linked_records[link.collection] = (report.linked_records[link.collection] || 0) + link.source_record_keys.length;
  }
  report.alias_sources.push(...aliasRecords(attributes.entities, ledger));
  unresolved.push(...requisites.unresolved, ...crossListings.unresolved, ...attributes.unresolved);
  unresolved.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  for (const entity of entities) {
    const ids = groupsOf.get(entity.id);
    if (ids?.length) entity.links.push({ collection: 'requirement_groups', source_key: 'program-requirement-groups', source_record_keys: ids });
  }
  // A program lists each catalog course its requirement groups name (required, or one of the choices).
  linkProgramCourses(entities, requirementGroups, new Set(courseIdentities.courses.map(course => course.id)));
  // Every node still alone gets a note on why, so it can be listed and read though nothing links to it.
  report.unlinked = markUnlinked(entities, snapshot.campus_topics ?? [], standaloneNodes as ReviewedStandaloneNodes);
  validateCampusIdentities(registry);
  return { registry, report, eventOrganizers: archway.organizers, courseIdentities, requirementGroups, campusBuildings, campusSchools: campusSchoolsArtifact(inputs.campusSchools), courseSubjects: subjects.artifact, graphRecords };
}
/** The Responsible Unit a college policy page names in its header ("Responsible Unit: | Payroll;"). */
export function responsibleUnit(sections: unknown): string | null {
  const list = (Array.isArray(sections) ? sections : [])
    .filter((section): section is { heading?: unknown; text?: unknown } => Boolean(section) && typeof section === 'object');
  const text = list.map(section => String(section.text ?? '')).join(' ').replace(/\s+/g, ' ');
  const found = /Responsible Unit:\s*\|?\s*([^;|]+)/.exec(text);
  if (found) return found[1].trim();
  // A page with no Responsible Unit header can name its office in a section headed Contacts
  // ("Office of the General Counsel"): the name, up to its phone, address or the next heading.
  const contacts = list.find(section => String(section.heading ?? '').trim().toLowerCase() === 'contacts');
  const named = String(contacts?.text ?? '').split(/\s*(?:\(\d|\d{3}-|\||;|\n|mailto:)/)[0]
    .replace(/\s+Procedure$/, '').trim();
  return named || null;
}
/** The site folder of a contact's reviewed website on www.ramapo.edu, or null. */
/** A contact's reviewed website on www.ramapo.edu: its site folder and its own path ("/publicsafety/id-cards/"). */
function reviewedWebsite(row: Row | undefined): { folder: string; path: string } | null {
  const metadata = row?.normalization_metadata as { evidence?: { website?: { url?: unknown } } } | undefined;
  const url = metadata?.evidence?.website?.url;
  const folder = typeof url === 'string' ? siteFolder(url) : null;
  if (!folder || typeof url !== 'string') return null;
  const path = new URL(url).pathname.toLowerCase().replace(/\/{2,}/g, '/');
  return { folder, path: path.endsWith('/') ? path : `${path}/` };
}
function listStrings(value: unknown): string[] { return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []; }

/** Use inside the publisher transaction after original rows/artifacts exist. */
export async function loadIdentitySnapshot(client: Pick<PoolClient, 'query'>, datasetId: string): Promise<IdentitySnapshot> {
  const snapshot: IdentitySnapshot = { campus_contacts: [], campus_hours: [], dining_hours: [], menu_items: [], programs: [], clubs: [], events: [], shuttle_routes: [], shuttle_trips: [], artifacts: {} };
  for (const table of ['campus_contacts', 'campus_hours', 'dining_hours', 'menu_items', 'programs'] as const) {
    const result = await client.query(`SELECT t.*, s.source_key FROM rockygpt_v2.${table} t JOIN rockygpt_v2.sources s ON s.id=t.source_id WHERE t.dataset_version_id=$1::uuid`, [datasetId]);
    snapshot[table] = result.rows;
  }
  for (const table of ['shuttle_routes', 'shuttle_trips', 'menu_documents', 'menu_listings', 'campus_topics', 'shuttle_stops', 'office_sections'] as const) {
    const result = await client.query(`SELECT t.*, s.source_key FROM rockygpt_v2.${table} t JOIN rockygpt_v2.sources s ON s.id=t.source_id WHERE t.dataset_version_id=$1::uuid`, [datasetId]);
    snapshot[table] = result.rows;
  }
  for (const [collection, table] of [['clubs', 'clubs'], ['events', 'campus_events']] as const) {
    const result = await client.query(`SELECT t.*, s.source_key FROM rockygpt_v2.${table} t JOIN rockygpt_v2.sources s ON s.id=t.source_id WHERE t.dataset_version_id=$1::uuid`, [datasetId]);
    snapshot[collection] = result.rows;
  }
  const artifacts = await client.query('SELECT artifact_key,payload FROM rockygpt_v2.release_artifacts WHERE dataset_version_id=$1::uuid', [datasetId]);
  snapshot.artifacts = Object.fromEntries(artifacts.rows.map((r: Row) => [r.artifact_key, r.payload]));
  return snapshot;
}
