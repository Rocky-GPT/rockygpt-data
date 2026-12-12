/**
 * Office sections: what an office's own site says, page by page. Every captured page under a
 * reviewed office site's folder on www.ramapo.edu (office-sites.json) is one row, with the
 * page's headed sections as captured, less the reviewed section cuts; a page whose cut no longer
 * matches is left out rather than published uncut. The identity compile links each office to the
 * pages of the folder its own reviewed website names, so "how do I request a transcript" is read
 * from the Registrar's pages, never from a search across the whole site.
 */
import { createHash } from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cutSections, readSkippedSections, type SkippedSection } from '../../ingestion/folder-sites';
import { type CapturedPage, type CapturedSection, pageKey } from '../directory/contact-evidence';

export interface OfficeSection { heading: string; text: string }

/** The reviewed site lists whose pages are published as sections: the student office sites, and
 * (11-18, blind-miss step 7) the 27 school, program and center sites, whose 562 pages were
 * downloaded every night but never searchable. The athletics site (ATHLETICS_SITE_FOLDER) is
 * added to them (11-18, blind-miss step 9: intramurals were in nothing the bot collects). */
export const SECTION_SITE_FILES = ['src/reference/office-sites.json', 'src/reference/academic-sites.json'];

/** The folders of those sites and their reviewed section cuts. */
export function sectionSites(files: readonly string[] = SECTION_SITE_FILES): {
  folders: Set<string>; cuts: Map<string, SkippedSection[]>;
} {
  const folders = new Set<string>();
  const cuts = new Map<string, SkippedSection[]>();
  for (const file of files) {
    for (const site of (JSON.parse(fs.readFileSync(file, 'utf8')) as { sites: Array<{ folder: string }> }).sites) {
      folders.add(site.folder);
    }
    for (const [key, cut] of readSkippedSections(file)) cuts.set(key, [...cuts.get(key) ?? [], ...cut]);
  }
  folders.add(ATHLETICS_SITE_FOLDER);
  return { folders, cuts };
}
export interface OfficeSectionsPage {
  /** The page key: host and path, the same key the evidence checks use. */
  key: string;
  folder: string;
  url: string;
  fetchedAt: string;
  sections: OfficeSection[];
  contentHash: string;
  /** When the page says it was last changed, so the Brain can tell a newer page from an older one. */
  modifiedAt?: string;
}

/** A section longer than this is kept to its start. 6,000 cut 124 sections of rules students ask
 * about (Residence Life's prohibited items); the Brain says the part of a long section that matches. */
export const MAX_SECTION_CHARS = 20000;
/** A page with more sections than this keeps its first ones. 60 cut 114 of the Residence Life
 * guide's 174 sections (Pets, Noise Violations, Special Diets, building access), which students ask
 * about; 300 keeps every captured page whole. */
export const MAX_PAGE_SECTIONS = 300;

/** The college's athletics site is one site of its own: its pages are the Athletics office's
 * (the office's reviewed website is https://ramapoathletics.com/). Its information pages
 * (intramurals, Bradley Center memberships) are collected weekly by ingestion/athletics.ts. */
export const ATHLETICS_SITE_FOLDER = 'ramapoathletics';

/** The first folder of a www.ramapo.edu address ("counseling" for /counseling/faq/), the
 * athletics site's own folder for a ramapoathletics.com address, or null. */
export function siteFolder(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (/^(www\.)?ramapoathletics\.com$/i.test(parsed.hostname)) return ATHLETICS_SITE_FOLDER;
    if (!/^(www\.)?ramapo\.edu$/i.test(parsed.hostname)) return null;
    const first = parsed.pathname.split('/').filter(Boolean)[0];
    return first ? first.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * A section holding FAQ items, as its own text before the first question and then one section per
 * question with its answer, so "what is the transfer credit limit" is one small section rather
 * than the tenth question of a long one.
 */
function faqItems(section: CapturedSection): OfficeSection[] {
  const asked = section.questions ?? [];
  // A section is published with its lines when the capture kept them (raw-collector shapedText):
  // a schedule's rows stay rows, each under its own label (11-18 blind misses, root cause 9).
  const body = section.shaped ?? section.text;
  if (!asked.length) return [{ heading: section.heading, text: body }];
  const first = body.indexOf(asked[0].question);
  const intro = first > 0 ? body.slice(0, first).trim() : '';
  return [...intro ? [{ heading: section.heading, text: intro }] : [],
    ...asked.map(entry => ({ heading: entry.question, text: entry.shaped ?? entry.answer }))];
}

/** The captured pages of the reviewed office sites, each with its sections less the cuts. */
export function officeSectionPages(pages: ReadonlyMap<string, CapturedPage>, folders: ReadonlySet<string>,
  cuts: ReadonlyMap<string, readonly SkippedSection[]>): OfficeSectionsPage[] {
  const rows: OfficeSectionsPage[] = [];
  for (const page of pages.values()) {
    const folder = siteFolder(page.url);
    if (!folder || !folders.has(folder)) continue;
    const key = pageKey(page.url);
    const kept = cutSections(page.sections, cuts.get(key) ?? []);
    if (!kept) continue;
    const sections = kept.flatMap(faqItems)
      .map(section => ({ heading: section.heading.replace(/\s+/g, ' ').trim(),
        text: section.text.trim().slice(0, MAX_SECTION_CHARS) }))
      .filter(section => section.text)
      .slice(0, MAX_PAGE_SECTIONS);
    if (!sections.length) continue;
    const contentHash = createHash('sha256').update(JSON.stringify(sections)).digest('hex');
    rows.push({ key, folder, url: page.url, fetchedAt: page.fetchedAt, sections, contentHash,
      ...(page.modifiedAt ? { modifiedAt: page.modifiedAt } : {}) });
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key));
}

/** A section said word for word on this many captured pages or more is the site's own frame (its
 * social links, menus, footer contacts, "page not found" text), not what a page says: on 2,114
 * office pages the 81 such sections were "Follow Ramapo" 656 times, "Virtual Tour" 700 and the
 * like, a quarter of all sections, crowding a how-to read out of the pages' own words. */
export const SITE_FRAME_PAGES = 10;

/** The pages less the sections said word for word on SITE_FRAME_PAGES pages or more; a page left
 * with none (a "page not found" page is only frame) is not published. */
export function withoutSiteFrame(pages: readonly OfficeSectionsPage[]): OfficeSectionsPage[] {
  const said = (section: OfficeSection) =>
    JSON.stringify([section.heading, section.text].map(part => part.replace(/\s+/g, ' ').trim().toLowerCase()));
  const on = new Map<string, Set<string>>();
  for (const page of pages) {
    for (const section of page.sections) {
      const key = said(section);
      on.set(key, (on.get(key) ?? new Set()).add(page.key));
    }
  }
  return pages.flatMap(page => {
    const sections = page.sections.filter(section => (on.get(said(section))?.size ?? 0) < SITE_FRAME_PAGES);
    if (!sections.length) return [];
    if (sections.length === page.sections.length) return [page];
    const contentHash = createHash('sha256').update(JSON.stringify(sections)).digest('hex');
    return [{ ...page, sections, contentHash }];
  });
}

/** A reviewed owner of an office site whose website claim names another folder or none. */
export interface SiteOwner { folder: string; owner: string; evidence_url: string; evidence_quote: string; note: string }
export interface SiteOwners { reviewed_on: string; sites: SiteOwner[] }

const folded = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** A reviewed site owner not linked tonight, and why. */
export interface WithheldSiteOwner { folder: string; owner: string; reason: string }

/**
 * The reviewed site owners whose evidence still holds: the quote is on its page in this run's
 * capture, the page is in the owned folder, and the folder is a reviewed office site. An owner
 * whose page changed (the quote is gone, or the page is not in this capture) is withheld, so it is
 * never linked from an older reading, and listed for review; the rest of the release publishes.
 * Until December 10, 2026 one changed page (the te site's post-baccalaureate page) stopped the whole
 * publish. A list that is wrong in itself (a folder twice, a folder that is not an office site,
 * evidence in another folder) still stops it.
 */
export function checkSiteOwners(reviewed: SiteOwners, pages: ReadonlyMap<string, CapturedPage>,
  folders: ReadonlySet<string>): { owners: SiteOwner[]; withheld: WithheldSiteOwner[] } {
  const problems: string[] = [];
  const owners: SiteOwner[] = [];
  const withheld: WithheldSiteOwner[] = [];
  const seen = new Set<string>();
  for (const site of reviewed.sites) {
    const fail = (why: string) => problems.push(`${site.folder}: ${why}`);
    const withhold = (reason: string) => withheld.push({ folder: site.folder, owner: site.owner, reason });
    if (seen.has(site.folder)) { fail('listed twice'); continue; }
    seen.add(site.folder);
    if (!folders.has(site.folder)) { fail('is not a reviewed office site'); continue; }
    if (siteFolder(site.evidence_url) !== site.folder) { fail('its evidence page is in another folder'); continue; }
    const page = pages.get(pageKey(site.evidence_url));
    if (!page) { withhold(`${site.evidence_url} is not in this capture`); continue; }
    const text = folded(page.sections.map(section => `${section.heading} ${section.text}`).join(' '));
    if (!text.includes(folded(site.evidence_quote))) { withhold(`the quote is no longer on ${site.evidence_url}`); continue; }
    owners.push(site);
  }
  if (problems.length) throw new Error(`Reviewed office site owners need review:\n${problems.join('\n')}`);
  return { owners, withheld };
}

/** Where a publish that withheld site owners leaves its note for the data-refresh incident. */
export const WITHHELD_SITE_OWNERS_REPORT = path.join('data', 'review', 'refresh-withheld-site-owners.md');

/** The withheld site owners as a review note, or null when every owner holds. */
export function withheldSiteOwnersReport(withheld: readonly WithheldSiteOwner[]): string | null {
  if (!withheld.length) return null;
  return ['Did not link these office sites to their reviewed owners because the evidence page changed;',
    'their pages still publish, linked to no office. Review each again in `src/reference/office-site-owners.json`:', '',
    ...withheld.map(site => `- ${site.folder} (${site.owner}): ${site.reason}`), ''].join('\n');
}
