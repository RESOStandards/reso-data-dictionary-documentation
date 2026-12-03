#!/usr/bin/env node

/**
 * RESO Data Dictionary Documentation Generator
 *
 * Reads DD XLSX reference sheets (Fields + Lookups tabs) for each version,
 * optionally fetches usage stats from the RESO aggs API,
 * and generates complete standalone HTML pages.
 *
 * Output directory: dd-output/ (copied into _site/ by the workflow)
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';
import {
  SEARCH_CURRENT_VERSION,
  orderSearchResults,
  resourceUsageShares,
  searchAdoptionWeight,
  searchNameWeight,
} from './search-ranking.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DD_DATA_DIR = join(__dirname, 'dd-data');
const OUTPUT_DIR = join(__dirname, 'dd-output');

// `active` marks the version currently in force. A version that is neither draft, active nor legacy
// shows no status badge: DD 2.0 is no longer the active version, but there is no settled term for
// its status, and labeling an earlier version people are certified on would read as a downgrade.
const VERSIONS = [
  { version: '1.7', label: 'DD 1.7', draft: false, active: false, legacy: true, approved: 'December 18, 2018' },
  { version: '2.0', label: 'DD 2.0', draft: false, active: false, legacy: false, approved: 'October 23, 2023' },
  { version: '2.1', label: 'DD 2.1', draft: false, active: true, legacy: false, approved: 'October 5, 2026' },
];

// Every page that names the current version reads it from here, so a flip is the one `active` edit above.
// The landing note once kept its own "DD 2.0" after 2.1 became active, and search ranking still keeps its
// own copy in search-ranking.mjs, so the build refuses to run when the two disagree rather than publishing
// a site that names one version as current and ranks another.
const ACTIVE_VERSIONS = VERSIONS.filter((v) => v.active);
if (ACTIVE_VERSIONS.length !== 1) {
  throw new Error(`VERSIONS must mark exactly one version active; it marks ${ACTIVE_VERSIONS.length}.`);
}
const [ACTIVE_VERSION] = ACTIVE_VERSIONS;
if (ACTIVE_VERSION.version !== SEARCH_CURRENT_VERSION) {
  throw new Error(
    `VERSIONS marks ${ACTIVE_VERSION.version} active but search-ranking.mjs ranks ${SEARCH_CURRENT_VERSION} as current.`,
  );
}

/** Landing-tile line for a ratified version whose approval date is not recorded here. */
const RATIFIED_NO_DATE_LABEL = 'Ratified';

/** The infographics section's name in the left menu, its breadcrumb and its page title. */
const INFOGRAPHICS_LABEL = 'Infographics';
const INFOGRAPHICS_SLUG = 'infographics';
/**
 * Graphics of how the industry uses the Data Dictionary, drawn from the Industry Aggregates, newest first. Each is a
 * self-contained page in `infographics/`, shown on a page of its own under every version. A graphic keeps the data run
 * it was made from: a later run is a new entry, so the gallery shows how things change.
 */
const INFOGRAPHICS_SOURCE_DIR = join(__dirname, 'infographics');
const INFOGRAPHICS = [
  {
    slug: 'wired-in',
    title: 'Wired In',
    summary: 'The smart home values in the Data Dictionary, where each one lives and how many markets send it',
    file: 'wired-in-2026-12-03.html',
    dataRun: 'Industry Aggregates, December 3, 2026',
  },
  {
    slug: 'built-to-withstand',
    title: 'Built to Withstand',
    summary: 'How markets send disaster mitigation features, and the field approved or proposed for each',
    file: 'built-to-withstand-2026-11-18.html',
    dataRun: 'Industry Aggregates, November 18, 2026',
  },
  {
    slug: 'the-waterline',
    title: 'The Waterline',
    summary: 'How markets describe water today, and where each idea lands in the draft WaterBody Shape',
    file: 'the-waterline-2026-11-18.html',
    dataRun: 'Industry Aggregates, November 18, 2026',
  },
  {
    slug: 'the-flag-and-the-detail',
    title: 'The Flag and the Detail',
    summary: 'Which Data Dictionary yes/no fields have partner fields, and which side markets send',
    file: 'the-flag-and-the-detail-2026-11-18.html',
    dataRun: 'Industry Aggregates, November 18, 2026',
  },
  {
    slug: 'sports-in-the-dictionary-2026-11',
    title: 'Sports in the Dictionary',
    summary: 'Which sports the Data Dictionary names, and on which fields markets report them',
    file: 'sports-in-the-dictionary-2026-11-18.html',
    dataRun: 'Industry Aggregates, November 18, 2026',
  },
  {
    slug: 'wood-underfoot',
    title: 'Wood Underfoot',
    summary: 'How many markets name each kind of wood in Property.Flooring',
    file: 'wood-underfoot-2026-11-18.html',
    dataRun: 'Industry Aggregates, November 18, 2026',
  },
];
const IN_DEVELOPMENT_LABEL = 'In development';

const DEFINITION_TRUNCATE_LENGTH = 150;

// Notes and Guidance: non-normative notes shown below an element's definition. The sheets do not carry them yet,
// so they come from notes-and-guidance.json; a version whose sheet has the column uses the sheet's text instead.
const NOTES_AND_GUIDANCE_PATH = join(__dirname, 'notes-and-guidance.json');
const NOTES_AND_GUIDANCE_COLUMN = 'Notes and Guidance';
const NOTES_AND_GUIDANCE_LABEL = 'Notes and Guidance';
const NOTES_AND_GUIDANCE_STANDING = 'Guidance only; the definition is the standard.';
const SEE_ALSO_PREFIX = 'See also:';
// A note longer than this many lines shows its first lines, faded, with a toggle to show the rest.
const NOTES_AND_GUIDANCE_CLAMP_LINES = 4;
const NOTES_AND_GUIDANCE_LINE_HEIGHT = 1.5;
const NOTES_AND_GUIDANCE_BODY_ID = 'dd-notes-body';
const NOTES_AND_GUIDANCE_SHOW_MORE = 'Show more';
const NOTES_AND_GUIDANCE_SHOW_LESS = 'Show less';
const DD_DOCS_FEEDBACK_EMAIL = 'dd+docs@reso.org';
/** The working draft of the next major version, linked from the landing page until it has pages of its own. */
const DD_V3_DRAFT_URL = 'https://docs.google.com/spreadsheets/d/1kqA6REFvuU-cEuS7b7N0m0IbrP9t_Z0lHlWYyLp3ymo/edit';
const DD_V3_DRAFT_LABEL = 'Data Dictionary 3.0 draft';
const XREF_KEY_LOOKUP_NAME = 'LookupName';

/** Marks a metadata attribute the Data Dictionary recommends but does not require. */
const SUGGESTED_TAG = '<small>Suggested</small>';
const suggestedLabel = label => `${label}${SUGGESTED_TAG}`;
const SUGGESTED_DIMENSION_PREFIX = 'Suggested';
/** A field synonym names the field but must not be served in its place. */
const FIELD_SYNONYMS_LABEL = 'Disallowed Synonyms';
/**
 * Why a field synonym is disallowed, shown on the label and in Terms and Definitions. It is the one case where a
 * provider may not keep a local element beside the standard one.
 */
const DISALLOWED_SYNONYMS_EXCEPTION =
  'Most local elements may stay as long as the standard one is also present; a field synonym is the exception.';
const DISALLOWED_SYNONYMS_HINT = `These names may not be used as fields at all, even alongside the standard field. ${DISALLOWED_SYNONYMS_EXCEPTION}`;
/** A label that explains itself on hover and on keyboard focus. `label` and `hint` are plain text. */
const hintedLabel = (label, hint) =>
  `<span class="dd-hint" tabindex="0">${escapeHtml(label)}<span class="dd-hint-text" role="tooltip">${escapeHtml(hint)}</span></span>`;

// ── Shared head/footer snippets ────────────────────────────────────
//
// The generated pages (landing, version landings, resource, field, lookup,
// 404) each build their own <head> and <footer> instead of using
// _layouts/default.html. That means cross-cutting concerns — analytics
// and the privacy popover — have to be injected by hand into each
// template. Defined once here so all surfaces stay in sync.

const GTAG_SNIPPET = `
  <!-- Google Analytics (GA4). No PII tracked. IP anonymization on. -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-JX709FW2GB"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-JX709FW2GB', { anonymize_ip: true });
  </script>`;

// Progressive enhancement: the link points directly at the privacy policy
// PDF so that if JavaScript is blocked (e.g. Brave Shields in strict mode,
// or any browser with JS disabled) the user still reaches the policy. When
// JS does run, the click handler in DATA_PRIVACY_DIALOG calls
// preventDefault() and opens the in-page modal instead.
const DATA_PRIVACY_FOOTER_LINK = ` &middot;
      <a href="https://www.reso.org/wp-content/uploads/2024/01/reso-website-privacy-policy_2024-01-02.pdf" id="dataPrivacyLink">Data Privacy</a>`;

const DATA_PRIVACY_DIALOG = `
  <style>
    /* Override the default <dialog> rendering with explicit modal
       positioning so the popover lands centered, with a visible
       backdrop, and with dark-mode-aware colors. Without these the
       browser defaults left the dialog in the top-left corner with
       no backdrop and poor contrast against a dark page. */
    #dataPrivacyDialog {
      position: fixed;
      inset: 0;
      margin: auto;
      width: min(32rem, calc(100vw - 2rem));
      max-height: calc(100vh - 4rem);
      padding: 1.5rem;
      border: 1px solid var(--reso-gray-300, #cbd5e0);
      border-radius: 0.5rem;
      background: #fff;
      color: var(--reso-gray-800, #2d3748);
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.35);
    }
    #dataPrivacyDialog::backdrop { background: rgba(0, 0, 0, 0.5); }
    #dataPrivacyDialog h2 { margin: 0 0 0.75rem; font-size: 1.125rem; color: inherit; }
    #dataPrivacyDialog p { margin: 0 0 0.75rem; line-height: 1.5; color: inherit; }
    #dataPrivacyDialog a { color: var(--reso-blue, #007e9e); }
    #dataPrivacyDialog form { text-align: right; margin-top: 1rem; }
    #dataPrivacyDialog button {
      padding: 0.4rem 0.875rem;
      border: 1px solid var(--reso-gray-300, #cbd5e0);
      background: var(--reso-gray-100, #edf2f7);
      color: var(--reso-gray-800, #2d3748);
      border-radius: 0.25rem;
      cursor: pointer;
      font: inherit;
    }
    #dataPrivacyDialog button:hover {
      background: var(--reso-gray-200, #e2e8f0);
    }
    html.dark #dataPrivacyDialog {
      background: #2d3748;
      color: #e2e8f0;
      border-color: #4a5568;
    }
    html.dark #dataPrivacyDialog button {
      background: #4a5568;
      color: #e2e8f0;
      border-color: #4a5568;
    }
    html.dark #dataPrivacyDialog button:hover { background: #2d3748; }
    html.dark #dataPrivacyDialog a { color: #63b3ed; }
  </style>
  <dialog id="dataPrivacyDialog">
    <h2>Data Privacy</h2>
    <p>This site uses Google Analytics to understand which pages and search queries are most useful so the documentation can be improved over time.</p>
    <p>No personal data is collected and no individuals are tracked. IP addresses are anonymized.</p>
    <p>For RESO's full privacy practices, see the <a href="https://www.reso.org/wp-content/uploads/2024/01/reso-website-privacy-policy_2024-01-02.pdf">RESO Privacy Policy (PDF)</a>.</p>
    <form method="dialog">
      <button>Close</button>
    </form>
  </dialog>
  <script>
    (function () {
      var link = document.getElementById('dataPrivacyLink');
      var dlg = document.getElementById('dataPrivacyDialog');
      if (link && dlg) {
        link.addEventListener('click', function (e) {
          e.preventDefault();
          if (typeof dlg.showModal === 'function') dlg.showModal();
          else dlg.setAttribute('open', '');
        });
      }
    })();
  </script>`;

// Resource descriptions sourced from the RESO Data Dictionary
const RESOURCE_DESCRIPTIONS = {
  Property: 'Fields commonly used in a Multiple Listing Service (MLS) listing.',
  Association: 'Fields pertaining to the local real estate trade association.',
  Caravan: 'Fields and lookups for the date, time, location and other particulars about caravan events.',
  CaravanStop: 'Stops along a caravan tour, connecting Caravan records to Open House records.',
  ContactListingNotes: 'Notes about a given listing from interactions between the contact and member within a consumer portal.',
  ContactListings: 'Maintains the relationship between contacts and members around listings in consumer portals.',
  Contacts: 'Information on client and other contacts of the member.',
  EntityEvent: 'An event log offering an alternative to timestamps, providing an OData-compliant logical timestamp methodology.',
  Field: 'Metadata about available fields on a given server in a predictable and user-friendly format.',
  HistoryTransactional: 'A transactional history of the listing, showing before and after values of field changes.',
  InternetTracking: 'A standard data set for recording and transfer of event-related information of real estate products.',
  InternetTrackingSummary: 'Sum of specific tracking events over a period of time, such as listings viewed or shared.',
  LockOrBox: 'Lockbox, smart lock and showing agent information.',
  Lookup: 'Metadata about lookups (enumerations) available on a given server.',
  Media: 'Photos, virtual tours, documents, supplements and other media related to listings.',
  Member: 'Roster of agents, brokers, appraisers, assistants, affiliates and other MLS/association members.',
  MemberAssociation: 'Joining information relating Member and Association records to each other.',
  MemberStateLicense: 'Supports members that hold multiple state licenses.',
  OUID: 'Organization Unique Identifier (UOI), a common ID system for organizations that exchange real estate data.',
  Office: 'Roster of offices who are members of the MLS and/or association.',
  OfficeAssociation: 'Joining information relating Office and Association records to each other.',
  OfficeCorporateLicense: 'Supports offices that hold multiple state licenses.',
  OpenHouse: 'Fields commonly used to record an open house event.',
  OtherPhone: 'Additional phone numbers for contacts or members, with type information.',
  PropertyGreenVerification: 'Multiple performance ratings applied to a property listing.',
  PropertyPowerProduction: 'Different means of producing power on a property, such as solar and wind systems.',
  PropertyPowerStorage: 'Different means of storing power on a property.',
  PropertyRooms: 'Detailed information about separate rooms in a property.',
  PropertyUnitTypes: 'Unit type details for residential income and multifamily properties.',
  Prospecting: 'Automatic email connecting Contacts and SavedSearch resources to send results matching saved search criteria.',
  Queue: 'Events that have occurred with records in other resources.',
  Rules: 'Business and system rules transmitted from host to client application.',
  SavedSearch: 'Saved search criteria and related data.',
  ShowingAppointment: 'Fields associated with showing appointments, including method, date, time and more.',
  ShowingAvailability: 'Fields associated with property availability for showings, including method, dates and duration.',
  ShowingRequest: 'Fields associated with showing requests, including method, date, time and more.',
  SocialMedia: 'Social media accounts for members, offices, contacts and other entities.',
  TeamMembers: 'Fields tying Member records to related Teams records.',
  Teams: 'Name and other information about teams of members who work together.',
  TransactionManagement: 'Tracking different types of transactions such as listing for sale or listing for lease.',
};

// ---------------------------------------------------------------------------
// CSV Parser — handles quoted fields with commas, newlines, escaped quotes
// ---------------------------------------------------------------------------

/**
 * Converts an Excel serial date number to M/D/YYYY string.
 */
const excelDateToString = serial => {
  const utcDays = Math.floor(serial - 25569);
  const date = new Date(utcDays * 86400000);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
};

/**
 * Reads an XLSX sheet and returns an array of row objects.
 * All values are coerced to trimmed strings (matching prior CSV behavior).
 * Excel date serial numbers are converted to M/D/YYYY format.
 */
const DATE_COLUMNS = new Set(['StatusChangeDate', 'RevisedDate']);

const readSheet = (workbook, sheetName) => {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { defval: '' }).map(row =>
    Object.fromEntries(
      Object.entries(row).map(([k, v]) => {
        const key = k.trim();
        if (DATE_COLUMNS.has(key) && typeof v === 'number') {
          return [key, excelDateToString(v)];
        }
        return [key, String(v ?? '').trim()];
      }),
    ),
  );
};

// ---------------------------------------------------------------------------
// Data Loading
// ---------------------------------------------------------------------------

const loadVersion = version => {
  const xlsxPath = join(DD_DATA_DIR, `RESODataDictionary-${version}.xlsx`);
  const workbook = XLSX.readFile(xlsxPath);

  const fields = readSheet(workbook, 'Fields');
  const lookups = readSheet(workbook, 'Lookups');

  const resourceMap = {};
  for (const field of fields) {
    const rn = field.ResourceName;
    if (!rn) continue;
    if (!resourceMap[rn]) resourceMap[rn] = [];
    resourceMap[rn].push(field);
  }

  const lookupMap = {};
  for (const lk of lookups) {
    const name = lk.LookupName;
    if (!name) continue;
    if (!lookupMap[name]) lookupMap[name] = [];
    lookupMap[name].push(lk);
  }

  return { resourceMap, lookupMap, fields, lookups };
};

// ---------------------------------------------------------------------------
// Notes and Guidance
// ---------------------------------------------------------------------------

const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A map of maps of strings: group (resource or lookup name), then element, then the note. */
const isNotesMap = value =>
  isPlainObject(value) &&
  Object.values(value).every(group => isPlainObject(group) && Object.values(group).every(note => typeof note === 'string'));

/** The notes file, checked. A malformed file stops the build rather than publishing pages without their notes. */
const loadNotesAndGuidance = () => {
  const parsed = JSON.parse(readFileSync(NOTES_AND_GUIDANCE_PATH, 'utf8'));
  if (!isPlainObject(parsed) || !isNotesMap(parsed.fields) || !isNotesMap(parsed.lookups)) {
    throw new Error(`${NOTES_AND_GUIDANCE_PATH} must hold "fields" and "lookups", each a map of maps of strings.`);
  }
  return { fields: parsed.fields, lookups: parsed.lookups };
};

const NOTES_AND_GUIDANCE = loadNotesAndGuidance();

/** The note the file holds for one element, or ''. Own keys only, so a name like "constructor" is never a note. */
const fileNote = (map, group, element) => (Object.hasOwn(map, group) && Object.hasOwn(map[group], element) ? map[group][element] : '');

/** A sheet row's notes: the row's own column when the sheet has one, otherwise the notes file. */
const rowNotes = (row, fromFile) => (Object.hasOwn(row, NOTES_AND_GUIDANCE_COLUMN) ? row[NOTES_AND_GUIDANCE_COLUMN] : fromFile());

const fieldNotes = (resourceName, field) => rowNotes(field, () => fileNote(NOTES_AND_GUIDANCE.fields, resourceName, field.StandardName));

/** A lookup value's notes, keyed in the file by its Legacy OData value, the name that does not change with display. */
const lookupValueNotes = (lookupName, lk) =>
  rowNotes(lk, () => fileNote(NOTES_AND_GUIDANCE.lookups, lookupName, lk.LegacyODataValue || lk.StandardLookupValue));

/** One escaped name, linked when `linkFor` knows its page. */
const linkedName = (name, linkFor) => {
  const url = linkFor(name);
  return url ? `<a href="${escapeHtml(url)}" class="dd-field-link">${escapeHtml(name)}</a>` : escapeHtml(name);
};

/**
 * A "See also:" clause as HTML. Each capitalized name in it that `linkFor` resolves, an element of this version,
 * becomes a link to its page; any other word stays plain text.
 */
const seeAlsoHtml = (clause, linkFor) => {
  const names = clause
    .slice(SEE_ALSO_PREFIX.length)
    .split(/(\b[A-Z][A-Za-z0-9]*\b)/)
    .map((part, index) => (index % 2 === 1 ? linkedName(part, linkFor) : escapeHtml(part)))
    .join('');
  return `${escapeHtml(SEE_ALSO_PREFIX)}${names}`;
};

/** Notes text as paragraphs, split on blank lines, with the "See also:" clause of each linked. */
const notesBodyHtml = (text, linkFor) =>
  text
    .split(/\n\s*\n/)
    .map(paragraph => {
      const at = paragraph.indexOf(SEE_ALSO_PREFIX);
      const before = escapeHtml(at < 0 ? paragraph : paragraph.slice(0, at)).replace(/\n/g, '<br>');
      return `<p>${before}${at < 0 ? '' : seeAlsoHtml(paragraph.slice(at), linkFor)}</p>`;
    })
    .join('');

/**
 * The Notes and Guidance callout for an element page, or '' when the element has none. It says the notes are
 * guidance, not the standard, and where to send suggestions, with the element named in the subject. A long note is
 * clamped by the page script once it has measured it, so with no script every note shows in full.
 */
const notesCalloutHtml = (text, linkFor, subject) => {
  if (!text) return '';
  const mailto = `mailto:${DD_DOCS_FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}`;
  const footer = `${NOTES_AND_GUIDANCE_STANDING} Suggestions and feedback: <a href="${escapeHtml(mailto)}" class="dd-notes-mail">${DD_DOCS_FEEDBACK_EMAIL}</a>`;
  const body = `<div class="dd-notes-body" id="${NOTES_AND_GUIDANCE_BODY_ID}">${notesBodyHtml(text, linkFor)}</div>`;
  const toggle = `<button type="button" class="dd-notes-toggle" aria-expanded="false" aria-controls="${NOTES_AND_GUIDANCE_BODY_ID}">${NOTES_AND_GUIDANCE_SHOW_MORE}</button>`;
  return `<div class="dd-notes-callout"><span class="dd-callout-label">${NOTES_AND_GUIDANCE_LABEL}</span>${body}${toggle}<p class="dd-notes-footer">${footer}</p></div>`;
};

/** Links a field note's names to the other fields of the same resource in this version. */
const fieldLinkFor = (version, resourceName, data, self) => {
  const names = new Set((data.resourceMap[resourceName] || []).map(f => f.StandardName));
  return name => (name !== self && names.has(name) ? ddUrl(version, resourceName, name) : undefined);
};

/** Links a lookup value note's names, given as Legacy OData values, to the other values of the same lookup. */
const lookupValueLinkFor = (version, lookupName, data, self) => {
  const displayByName = new Map(
    (data.lookupMap[lookupName] || []).map(v => [v.LegacyODataValue || v.StandardLookupValue, v.StandardLookupValue]),
  );
  return name =>
    name !== self && displayByName.has(name)
      ? `/DD${version}/lookups/${encodeURIComponent(lookupName)}/${encodeURIComponent(displayByName.get(name))}/`
      : undefined;
};

/**
 * Builds a reverse index: LookupName → [{resourceName, fieldName, field}]
 * Used to show which fields reference each lookup on shared lookup pages.
 */
const buildLookupUsageIndex = data => {
  const index = {};
  for (const [resourceName, fields] of Object.entries(data.resourceMap)) {
    for (const field of fields) {
      const ln = field.LookupName;
      if (!ln) continue;
      if (!index[ln]) index[ln] = [];
      index[ln].push({ resourceName, fieldName: field.StandardName, field });
    }
  }
  return index;
};

// ---------------------------------------------------------------------------
// Navigation Tree Builder
// ---------------------------------------------------------------------------

function buildGroupTree(fields) {
  const tree = {};
  for (const field of fields) {
    const groups = (field.Groups || '')
      .split(',')
      .map(g => g.trim())
      .filter(Boolean);
    if (groups.length === 0) {
      if (!tree._ungrouped) tree._ungrouped = [];
      tree._ungrouped.push(field.StandardName);
      continue;
    }

    let node = tree;
    for (const group of groups) {
      if (!node[group]) node[group] = {};
      node = node[group];
    }
    if (!node._fields) node._fields = [];
    node._fields.push(field.StandardName);
  }
  return tree;
}

// ---------------------------------------------------------------------------
// Aggs API Client
// ---------------------------------------------------------------------------

/**
 * Local-file usage source: RESO_AGGS_FILE points at an IndustryAggregatesSummary(.enriched).json.
 * Reproduces the search API's projection exactly (mean + recipients per field; lookups likewise; a
 * field with no mean is omitted). When the file carries an `expansions` section, expansion fields
 * take their adoption from it instead (see applyExpansionUsage).
 */
function loadUsageStatsFromFile(allData, filePath) {
  console.log(`Loading usage stats from file: ${filePath}`);
  const file = JSON.parse(readFileSync(filePath, 'utf8'));
  const aggs = file.aggs || {};
  const project = rec => (rec?.dataAvailabilityMean ? { mean: rec.dataAvailabilityMean, recipients: rec.numUniqueRecipientUois || null } : null);
  const out = {};
  const { fieldsByResource, lookupsByField } = buildUsagePayloadSets(allData);
  for (const [resourceName, fieldSet] of Object.entries(fieldsByResource)) {
    for (const fieldName of fieldSet) {
      const rec = aggs[resourceName]?.[fieldName];
      const base = project(rec);
      if (!base) continue;
      if (!out[resourceName]) out[resourceName] = {};
      out[resourceName][fieldName] = base;
    }
  }
  for (const [key, lookupSet] of Object.entries(lookupsByField)) {
    const [resourceName, fieldName] = key.split(':');
    for (const lookupValue of lookupSet) {
      const base = project(aggs[resourceName]?.[fieldName]?.lookups?.[lookupValue]);
      if (!base) continue;
      if (!out[resourceName]) out[resourceName] = {};
      if (!out[resourceName][fieldName]) out[resourceName][fieldName] = {};
      if (!out[resourceName][fieldName].lookups) out[resourceName][fieldName].lookups = {};
      out[resourceName][fieldName].lookups[lookupValue] = base;
    }
  }
  if (file.expansions) applyExpansionUsage(out, allData, file.expansions);
  return out;
}

/**
 * Adoption for expansion fields (Simple Data Type Resource or Collection with a Source Resource).
 * The `aggs` section counts a navigation only when a report listed it as a field, which under-counts
 * badly (Property.Rooms shows 4 organizations there against 191 that delivered rooms through the
 * expansion). `expansions[parent][child].records.recipients` is the number of organizations whose
 * reports fetched expanded records for that parent → child pair. That count belongs to a field
 * exactly when it is the only expansion field on the resource targeting that child (Rooms →
 * PropertyRooms, Media → Media); that count also covers every local spelling of the navigation
 * (Rooms / Room / PropertyRooms), which is why it is preferred over the per-navigation entry there.
 * When several fields share a child (ListAgent / BuyerAgent / CoListAgent / CoBuyerAgent → Member)
 * the pair count cannot be attributed to one of them; those fields use
 * `expansions[parent][child].navigations[field]` — organizations whose certification expanded that
 * navigation by name and received records for the parent — when the aggregates carry the split, and
 * otherwise show no usage. Either way the `aggs` row for an expansion field is discarded, since it
 * never measured adoption.
 */
function applyExpansionUsage(out, allData, expansions) {
  // resource → child resource → the expansion field names that target it, across all rendered versions
  const targets = {};
  for (const { data } of allData) {
    for (const [resourceName, fields] of Object.entries(data.resourceMap)) {
      for (const field of fields) {
        if ((field.SimpleDataType === 'Resource' || field.SimpleDataType === 'Collection') && field.SourceResource) {
          if (!targets[resourceName]) targets[resourceName] = {};
          if (!targets[resourceName][field.SourceResource]) targets[resourceName][field.SourceResource] = new Set();
          targets[resourceName][field.SourceResource].add(field.StandardName);
        }
      }
    }
  }
  const count = v => (Array.isArray(v) ? v.length : typeof v === 'number' ? v : 0);
  let applied = 0;
  let unattributed = 0;
  for (const [resourceName, children] of Object.entries(targets)) {
    for (const [child, fieldNames] of Object.entries(children)) {
      const pair = expansions[resourceName]?.[child];
      for (const fieldName of fieldNames) {
        delete out[resourceName]?.[fieldName];
        const recipients = fieldNames.size === 1 ? count(pair?.records?.recipients) : count(pair?.navigations?.[fieldName]?.recipients);
        if (!recipients) {
          if (pair && fieldNames.size > 1) unattributed += 1;
          continue;
        }
        if (!out[resourceName]) out[resourceName] = {};
        out[resourceName][fieldName] = { mean: null, recipients };
        applied += 1;
      }
    }
  }
  console.log(`  expansion fields: ${applied} with adoption from expansions, ${unattributed} sharing a child resource without a per-navigation split`);
}

// The set of resources/fields and lookups the site asks the usage source about (shared by both sources).
function buildUsagePayloadSets(allData) {
  const fieldsByResource = {};
  const lookupsByField = {};
  for (const { data } of allData) {
    for (const [resourceName, fields] of Object.entries(data.resourceMap)) {
      if (!fieldsByResource[resourceName]) fieldsByResource[resourceName] = new Set();
      for (const field of fields) {
        if (field.StandardName) fieldsByResource[resourceName].add(field.StandardName);
        if (field.LookupStatus?.includes('with Enumerations') && field.LookupName) {
          const lkKey = `${resourceName}:${field.StandardName}`;
          if (!lookupsByField[lkKey]) lookupsByField[lkKey] = new Set();
          for (const lk of data.lookupMap[field.LookupName] || []) {
            if (lk.StandardLookupValue) lookupsByField[lkKey].add(lk.StandardLookupValue);
          }
        }
      }
    }
  }
  return { fieldsByResource, lookupsByField };
}

async function fetchUsageStats(allData) {
  if (process.env.RESO_AGGS_FILE) return loadUsageStatsFromFile(allData, process.env.RESO_AGGS_FILE);
  const { TOKEN_URI, CLIENT_ID, CLIENT_SECRET, RESO_AGGS_URL } = process.env;
  if (!TOKEN_URI || !CLIENT_ID || !CLIENT_SECRET || !RESO_AGGS_URL) {
    console.log('Aggs API credentials not found, skipping usage stats');
    return null;
  }

  console.log('Fetching OAuth2 token...');
  const tokenRes = await fetch(TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: 'client_credentials',
    }),
  });
  if (!tokenRes.ok) {
    console.warn('Failed to get OAuth2 token:', tokenRes.status);
    return null;
  }
  const { access_token } = await tokenRes.json();

  // Build a combined payload from all versions (union of resources/fields/lookups)
  const { fieldsByResource, lookupsByField } = buildUsagePayloadSets(allData);

  const payload = [];
  for (const [resourceName, fieldSet] of Object.entries(fieldsByResource)) {
    const fieldNames = [...fieldSet];
    if (fieldNames.length > 0) {
      payload.push({ resourceName, fieldNames });
    }
  }
  for (const [key, lookupSet] of Object.entries(lookupsByField)) {
    const [resourceName, fieldName] = key.split(':');
    const lookupValues = [...lookupSet];
    if (lookupValues.length > 0) {
      payload.push({ resourceName, fieldName, lookupValues });
    }
  }

  console.log(`Fetching usage stats (${payload.length} queries)...`);
  const aggsRes = await fetch(RESO_AGGS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${access_token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!aggsRes.ok) {
    console.warn('Failed to fetch aggs:', aggsRes.status);
    return null;
  }

  return aggsRes.json();
}

// ---------------------------------------------------------------------------
// HTML Helpers
// ---------------------------------------------------------------------------

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function truncate(str, len) {
  if (!str || str.length <= len) return str || '';
  return `${str.slice(0, len).replace(/\s+\S*$/, '')}...`;
}

function formatNumber(n) {
  return Number(n).toLocaleString('en-US');
}

/**
 * Adoption ratio (0..1) → display string. A positive ratio that rounds to 0% reads "< 1%"
 * so a value adopted by at least one organization never displays as 0%.
 */
function formatPercent(ratio) {
  if (ratio === null || ratio === undefined) return null;
  const pct = Math.round(ratio * 100);
  if (pct === 0 && ratio > 0) return '< 1%';
  return `${pct}%`;
}

function usageHtml(stats, totalProviders) {
  if (!stats) {
    return `<div class="dd-usage dd-usage-na">
      <span class="dd-usage-label">Adoption</span><span class="dd-usage-value">0%</span>
      <p class="dd-usage-note">Usage data not yet available</p>
    </div>`;
  }
  const total = totalProviders || 0;
  const pct = total ? formatPercent(stats.recipients / total) : '0%';
  const adoptionDetail = total ? `${formatNumber(stats.recipients)} of ${formatNumber(total)} Organizations` : '';
  return `<div class="dd-usage">
    <span class="dd-usage-label">Adoption</span>
    <span class="dd-usage-value">${pct}</span>
    ${adoptionDetail ? `<span class="dd-usage-detail">${adoptionDetail}</span>` : ''}
  </div>`;
}

function usageBadge(stats, totalProviders) {
  if (!stats) return '<span class="dd-usage-badge dd-usage-badge-na">&mdash;</span>';
  const pct = totalProviders ? formatPercent(stats.recipients / totalProviders) : formatPercent(stats.mean);
  return `<span class="dd-usage-badge">${pct}</span>`;
}

function ddUrl(version, ...parts) {
  return `/DD${version}/${parts.map(p => encodeURIComponent(p)).join('/')}/`;
}

function breadcrumbHtml(version, versionLabel, items) {
  let html = `<nav class="dd-breadcrumb" data-pagefind-ignore><a href="/">Data Dictionary</a> <span class="dd-breadcrumb-sep">/</span> <a href="/DD${version}/">${escapeHtml(versionLabel)}</a>`;
  for (const item of items) {
    html += ` <span class="dd-breadcrumb-sep">/</span> `;
    if (item.url) {
      html += `<a href="${item.url}">${escapeHtml(item.label)}</a>`;
    } else {
      html += `<span>${escapeHtml(item.label)}</span>`;
    }
  }
  html += '</nav>';
  return html;
}

// ---------------------------------------------------------------------------
// Shared CSS/JS extracted into functions so they can be written as external files
// ---------------------------------------------------------------------------

function getPageCSS() {
  return `    :root {
      --reso-navy: #1a2f58;
      --reso-navy-dark: #0f1d38;
      --reso-navy-light: #2a4a7f;
      --reso-orange: #ff9900;
      --reso-orange-light: #fff3e0;
      --reso-green: #38a169;
      --reso-green-light: #e6f7ed;
      --reso-blue: #007e9e;
      --reso-blue-light: #e0f4f8;
      --reso-gray-50: #f7fafc;
      --reso-gray-100: #edf2f7;
      --reso-gray-200: #e2e8f0;
      --reso-gray-300: #cbd5e0;
      --reso-gray-500: #718096;
      --reso-gray-600: #4a5568;
      --reso-gray-700: #2d3748;
      --reso-gray-800: #1a202c;
      --reso-gray-900: #171923;
    }

    html.dark {
      --reso-gray-50: #1a202c;
      --reso-gray-100: #2d3748;
      --reso-gray-200: #4a5568;
      --reso-gray-300: #718096;
      --reso-gray-500: #a0aec0;
      --reso-gray-600: #cbd5e0;
      --reso-gray-700: #e2e8f0;
      --reso-gray-800: #edf2f7;
      --reso-gray-900: #f7fafc;
      --reso-green-light: rgba(56,161,105,0.15);
      --reso-orange-light: rgba(255,153,0,0.15);
      --reso-blue-light: rgba(0,126,158,0.15);
    }
    html.dark .dd-metadata-card,
    html.dark .dd-resource-card,
    html.dark .search-modal { background: var(--reso-gray-100); }
    html.dark .dd-resource-card { border-color: var(--reso-gray-200); }
    html.dark .dd-resource-card h3 { color: #edf2f7; }
    html.dark .dd-metadata-card h2 { color: #edf2f7; }
    html.dark .dd-metadata-card h3 { color: #a0aec0; }
    html.dark .dd-resource-count { color: var(--reso-gray-500); }
    html.dark .dd-sidebar { background: var(--reso-gray-50); border-color: var(--reso-gray-200); }
    html.dark .dd-sidebar-title { color: #edf2f7; }
    html.dark .dd-sidebar-header { border-color: var(--reso-gray-200); }
    html.dark .dd-version-select { background: var(--reso-gray-100); border-color: var(--reso-gray-200); color: var(--reso-gray-700); }
    html.dark .dd-sidebar-search input { background: var(--reso-gray-100); border-color: var(--reso-gray-200); color: var(--reso-gray-700); }
    html.dark .dd-definition-callout { background: var(--reso-gray-100); color: var(--reso-gray-600); border-left-color: var(--reso-blue); }
    html.dark .dd-notes-callout { --dd-notes-bg: var(--reso-gray-100); color: var(--reso-gray-600); border-left-color: var(--reso-gray-300); }
    html.dark .dd-notes-callout .dd-notes-footer { color: var(--reso-gray-500); }
    html.dark .dd-page-legacy-value { color: var(--reso-gray-500); }
    html.dark .dd-page-legacy-value code { background: var(--reso-gray-200); color: var(--reso-gray-700); }
    html.dark .dd-copy-btn { color: var(--reso-gray-500); }
    html.dark .dd-copy-btn:hover { color: var(--reso-blue); background: var(--reso-gray-200); }
    html.dark .dd-fields-table,
    html.dark .dd-lookups-table { background: var(--reso-gray-100); border-color: var(--reso-gray-200); }
    html.dark .dd-fields-table th,
    html.dark .dd-lookups-table th { background: var(--reso-gray-50); color: var(--reso-gray-500); }
    html.dark .dd-fields-table td,
    html.dark .dd-lookups-table td { color: var(--reso-gray-600); }
    html.dark .dd-fields-table th, html.dark .dd-fields-table td,
    html.dark .dd-lookups-table th, html.dark .dd-lookups-table td { border-bottom-color: var(--reso-gray-200); }
    html.dark .dd-fields-table tbody tr:nth-child(even),
    html.dark .dd-lookups-table tbody tr:nth-child(even) { background: rgba(255, 255, 255, 0.03); }
    html.dark .dd-fields-table tbody tr:hover,
    html.dark .dd-lookups-table tbody tr:hover { background: var(--reso-gray-200); }
    html.dark .dd-field-link,
    html.dark .dd-notes-mail,
    html.dark .dd-notes-toggle,
    html.dark .dd-fields-table td:first-child > a,
    html.dark .dd-lookups-table a,
    html.dark .dd-more-link { color: #63b3ed; }
    html.dark .dd-collapsible { background: var(--reso-gray-100); border-color: var(--reso-gray-200); }
    html.dark .dd-collapsible-toggle { background: var(--reso-gray-50); color: #edf2f7; }
    html.dark .dd-collapsible-toggle:hover { background: var(--reso-gray-200); }
    html.dark .dd-toggle-icon { color: var(--reso-gray-500); }
    html.dark .dd-usage-value { color: #edf2f7; }
    html.dark .dd-usage-label { color: var(--reso-gray-500); }
    html.dark .dd-group-heading { color: #edf2f7; border-bottom-color: var(--reso-gray-200); }

    * { margin: 0; padding: 0; box-sizing: border-box; }
    html { overflow-x: hidden; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: var(--reso-gray-50);
      color: var(--reso-gray-700);
      line-height: 1.6;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    /* Header */
    .site-header {
      background: var(--reso-navy);
      padding: 0 1.5rem;
      height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      position: sticky;
      top: 0;
      z-index: 50;
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    }
    .site-header a { color: white; text-decoration: none; }
    .header-logo {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.025em;
    }
    .header-logo img { height: 36px; width: auto; }
    .header-nav { display: flex; gap: 1.5rem; align-items: center; }
    .header-nav a {
      font-size: 0.875rem;
      font-weight: 500;
      opacity: 0.85;
      transition: opacity 0.15s;
    }
    .header-nav a:hover { opacity: 1; color: var(--reso-orange); }

    .menu-toggle {
      display: none;
      background: none;
      border: none;
      cursor: pointer;
      padding: 0.5rem;
      color: white;
    }
    .menu-toggle svg { width: 24px; height: 24px; fill: currentColor; }

    @media (max-width: 768px) {
      .site-header { flex-wrap: wrap; height: auto; min-height: 64px; max-width: 100vw; overflow: hidden; }
      .menu-toggle { display: block; order: 3; }
      .theme-toggle { margin-top: 0.5rem; justify-content: center; }
      .header-nav {
        display: none;
        flex-direction: column;
        width: 100%;
        gap: 0;
        padding: 0.5rem 0 1rem;
        border-top: 1px solid rgba(255,255,255,0.15);
        order: 4;
      }
      .header-nav.open { display: flex; }
      .header-nav a {
        padding: 0.625rem 0;
        opacity: 1;
        border-bottom: 1px solid rgba(255,255,255,0.08);
      }
      .header-nav a:last-of-type { border-bottom: none; }
      .search-trigger { margin-top: 0.5rem; justify-content: center; }
      .search-trigger kbd { display: none; }
    }

    /* Search trigger */
    .search-trigger {
      background: rgba(255,255,255,0.15);
      border: 1px solid rgba(255,255,255,0.25);
      border-radius: 0.375rem;
      color: rgba(255,255,255,0.7);
      font-size: 0.8125rem;
      padding: 0.375rem 0.75rem;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 0.5rem;
      transition: background 0.15s;
    }
    .search-trigger:hover {
      background: rgba(255,255,255,0.25);
      color: white;
    }
    .search-trigger svg { width: 14px; height: 14px; fill: currentColor; }
    .search-trigger kbd {
      font-family: inherit;
      font-size: 0.6875rem;
      background: rgba(255,255,255,0.15);
      border-radius: 0.25rem;
      padding: 0.125rem 0.375rem;
    }

    /* Theme toggle */
    .theme-toggle {
      background: rgba(255,255,255,0.15);
      border: 1px solid rgba(255,255,255,0.25);
      color: rgba(255,255,255,0.7);
      cursor: pointer;
      padding: 0.375rem 0.5rem;
      border-radius: 0.375rem;
      transition: background 0.15s;
      display: flex;
      align-items: center;
    }
    .theme-toggle:hover { background: rgba(255,255,255,0.25); color: white; }
    .theme-toggle svg { width: 16px; height: 16px; fill: currentColor; }
    .theme-toggle .icon-moon { display: block; }
    .theme-toggle .icon-sun { display: none; }
    html.dark .theme-toggle .icon-moon { display: none; }
    html.dark .theme-toggle .icon-sun { display: block; }

    /* Search modal */
    .search-modal-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.5);
      z-index: 100;
      align-items: flex-start;
      justify-content: center;
      padding-top: 10vh;
    }
    .search-modal-overlay.active { display: flex; }
    body.search-open { overflow: hidden; }
    .search-modal {
      background: white;
      border-radius: 0.75rem;
      width: 90%;
      max-width: 640px;
      height: 70vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
    }
    @media (max-width: 768px) {
      .search-modal-overlay { padding-top: 1rem; }
      .search-modal { width: calc(100% - 1.5rem); height: 85vh; border-radius: 0.5rem; }
    }

    /* Pagefind layout — input+pills fixed at top, drawer scrolls */
    #search, .pagefind-ui, .pagefind-ui .pagefind-ui__form {
      display: flex !important;
      flex-direction: column !important;
      flex: 1 !important;
      min-height: 0 !important;
    }
    .pagefind-ui .pagefind-ui__form {
      padding: 1rem 1rem 0 !important;
      position: relative !important;
    }
    /* Search icon — vertically center in input */
    .pagefind-ui .pagefind-ui__form::before {
      position: absolute !important;
      top: 1.875rem !important;
      left: 1.625rem !important;
      width: 18px !important;
      height: 18px !important;
    }
    .pagefind-ui .pagefind-ui__search-input {
      border: 1.5px solid var(--reso-gray-300) !important;
      border-radius: 0.5rem !important;
      padding: 0.625rem 3.5rem 0.625rem 2.5rem !important;
      font-size: 1rem !important;
      color: var(--reso-gray-800) !important;
      background: var(--reso-gray-50) !important;
      font-family: inherit !important;
      height: auto !important;
    }
    .pagefind-ui .pagefind-ui__search-input::placeholder { color: var(--reso-gray-500) !important; }
    .pagefind-ui .pagefind-ui__search-input:focus {
      border-color: var(--reso-blue) !important;
      box-shadow: 0 0 0 3px rgba(0,126,158,0.15) !important;
      outline: none !important;
    }
    /* Custom search input overlay */
    .dd-search-input {
      width: 100%;
      border: 1.5px solid var(--reso-gray-300);
      border-radius: 0.5rem;
      padding: 0.625rem 3.5rem 0.625rem 2.5rem;
      font-size: 1rem;
      color: var(--reso-gray-800);
      background: var(--reso-gray-50);
      font-family: inherit;
      box-sizing: border-box;
    }
    .dd-search-input::placeholder { color: var(--reso-gray-500); }
    .dd-search-input:focus {
      border-color: var(--reso-blue);
      box-shadow: 0 0 0 3px rgba(0,126,158,0.15);
      outline: none;
    }
    html.dark .dd-search-input { background: #2d3748; border-color: #4a5568; color: #e2e8f0; }
    html.dark .dd-search-input::placeholder { color: #718096; }
    /* Clear button — vertically center in input */
    .pagefind-ui .pagefind-ui__search-clear {
      position: absolute !important;
      top: 1rem !important;
      right: 1.5rem !important;
      color: var(--reso-gray-500) !important;
      font-size: 0.8125rem !important;
      font-weight: 500 !important;
      background: none !important;
      border: none !important;
      padding: 0.125rem 0.375rem !important;
      cursor: pointer !important;
    }
    .pagefind-ui .pagefind-ui__search-clear:hover { color: var(--reso-gray-800) !important; }

    /* Filter pills — injected before the drawer */
    .dd-search-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.5rem 0 0.75rem;
      border-bottom: 1px solid var(--reso-gray-200);
    }
    .dd-search-filters {
      display: flex;
      gap: 0.375rem;
      flex-wrap: wrap;
    }
    .dd-search-filter-pill {
      padding: 0.1875rem 0.625rem;
      border-radius: 0.25rem;
      border: 1px solid var(--reso-gray-200);
      background: transparent;
      color: var(--reso-gray-600);
      font-size: 0.6875rem;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.1s;
    }
    .dd-search-filter-pill:hover { border-color: var(--reso-blue); color: var(--reso-blue); }
    .dd-search-filter-pill.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    .dd-search-count {
      font-size: 0.6875rem;
      color: var(--reso-gray-500);
      white-space: nowrap;
    }

    /* Hide Pagefind's Load more button (infinite scroll), message (we show our own count), filter panel */
    .pagefind-ui .pagefind-ui__button { height: 0 !important; overflow: hidden !important; opacity: 0 !important; padding: 0 !important; margin: 0 !important; border: none !important; }
    .pagefind-ui .pagefind-ui__message { position: absolute !important; width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; }
    .pagefind-ui .pagefind-ui__filter-panel { position: absolute !important; width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; }

    /* Drawer fills remaining space and scrolls */
    .pagefind-ui .pagefind-ui__drawer {
      padding: 0 1rem 1rem !important;
      overflow-y: auto !important;
      flex: 1 !important;
      min-height: 0 !important;
    }
    .pagefind-ui .pagefind-ui__result-link { color: var(--reso-blue) !important; font-weight: 600 !important; }
    .pagefind-ui .pagefind-ui__result-excerpt { font-size: 0.8125rem !important; color: var(--reso-gray-600) !important; line-height: 1.5 !important; }
    .pagefind-ui .pagefind-ui__result-tags { display: none !important; }
    .pagefind-ui .pagefind-ui__result { border-color: var(--reso-gray-200) !important; padding: 0.75rem 0 !important; }

    /* Welcome state */
    .dd-search-welcome {
      display: none;
      text-align: center;
      padding: 2rem 1rem 3rem;
      color: var(--reso-gray-500);
      font-size: 0.9375rem;
      flex: 1;
      align-items: center;
      justify-content: flex-start;
      flex-direction: column;
      padding-top: 2rem;
    }
    .dd-search-welcome.visible { display: flex; }
    .dd-search-welcome-icon { font-size: 2rem; margin-bottom: 0.75rem; opacity: 0.6; }
    .dd-search-welcome p { margin: 0 0 0.5rem; line-height: 1.5; }
    .dd-search-hint { font-size: 0.75rem; opacity: 0.7; }
    .dd-search-hint kbd {
      display: inline-block;
      padding: 0.125rem 0.375rem;
      font-size: 0.6875rem;
      font-family: inherit;
      background: var(--reso-gray-200);
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.25rem;
    }
    html.dark .dd-search-welcome { color: #a0aec0; }
    html.dark .dd-search-hint kbd { background: #2d3748; border-color: #4a5568; color: #a0aec0; }

    /* No results message */
    .dd-search-empty {
      display: none;
      text-align: center;
      padding: 3rem 1rem;
      color: var(--reso-gray-500);
      font-size: 0.875rem;
    }
    .dd-search-empty.visible { display: block; }
    html.dark .dd-search-empty { color: #a0aec0; }

    /* Version badge in results */
    .dd-result-version {
      display: inline-block;
      font-size: 0.625rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      padding: 0.125rem 0.4375rem;
      border-radius: 0.1875rem;
      background: var(--reso-gray-100);
      color: var(--reso-gray-500);
      margin-left: 0.5rem;
      vertical-align: middle;
    }

    /* Dark mode search */
    html.dark .search-modal { background: #1e293b !important; }
    html.dark .pagefind-ui .pagefind-ui__form { background: #1e293b; }
    html.dark .pagefind-ui .pagefind-ui__search-input { background: #2d3748 !important; border-color: #4a5568 !important; color: #e2e8f0 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-input::placeholder { color: #718096 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-clear { color: #a0aec0 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-clear:hover { color: #e2e8f0 !important; }
    html.dark .dd-search-meta { border-color: #4a5568; }
    html.dark .pagefind-ui .pagefind-ui__result-link { color: #63b3ed !important; }
    html.dark .pagefind-ui .pagefind-ui__result-excerpt { color: #a0aec0 !important; }
    html.dark .pagefind-ui .pagefind-ui__result { border-color: #4a5568 !important; }
    html.dark .dd-search-filter-pill { background: transparent; border-color: #4a5568; color: #a0aec0; }
    html.dark .dd-search-filter-pill:hover { border-color: #63b3ed; color: #63b3ed; }
    html.dark .dd-search-filter-pill.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    html.dark .dd-result-version { background: #2d3748; color: #a0aec0; }

    /* Footer */
    .site-footer {
      background: var(--reso-navy);
      color: rgba(255,255,255,0.6);
      text-align: center;
      padding: 1.5rem;
      font-size: 0.8125rem;
    }
    .site-footer a { color: rgba(255,255,255,0.8); text-decoration: none; }
    .site-footer a:hover { color: var(--reso-orange); }
    .dd-page-generated {
      border-top: 1px solid var(--reso-gray-200);
      margin-top: 2rem;
      padding-top: 0.75rem;
      font-size: 0.75rem;
      color: var(--reso-gray-400);
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .dd-page-generated a {
      color: var(--reso-gray-500);
      text-decoration: none;
    }
    .dd-page-generated a:hover {
      color: var(--reso-blue);
      text-decoration: underline;
    }

    /* DD Layout */
    .dd-layout {
      display: flex;
      flex: 1;
    }

    /* Sidebar */
    .dd-sidebar {
      width: 280px;
      min-width: 280px;
      background: white;
      border-right: 1px solid var(--reso-gray-200);
      overflow-y: auto;
      position: sticky;
      top: 64px;
      height: calc(100vh - 64px);
      padding: 1rem 0;
      font-size: 0.8125rem;
    }
    .dd-sidebar-header {
      padding: 0 1rem 0.75rem;
      border-bottom: 1px solid var(--reso-gray-200);
      margin-bottom: 0.75rem;
    }
    .dd-sidebar-title {
      font-size: 0.875rem;
      font-weight: 700;
      color: var(--reso-navy);
      margin-bottom: 0.5rem;
    }
    .dd-version-select {
      width: 100%;
      padding: 0.375rem 0.5rem;
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.375rem;
      font-size: 0.8125rem;
      color: var(--reso-gray-700);
      background: white;
      cursor: pointer;
    }
    .dd-version-select:focus {
      outline: none;
      border-color: var(--reso-blue);
      box-shadow: 0 0 0 2px rgba(0,126,158,0.15);
    }

    .dd-sidebar-search {
      position: relative;
      padding: 0 1rem;
      margin-bottom: 0.75rem;
      cursor: pointer;
    }
    .dd-sidebar-search input {
      width: 100%;
      padding: 0.375rem 0.5rem 0.375rem 2rem;
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.375rem;
      font-size: 0.8125rem;
      color: var(--reso-gray-600);
      background: white;
      cursor: pointer;
    }
    .dd-sidebar-search input:hover { border-color: var(--reso-blue); }
    .dd-sidebar-search-icon {
      position: absolute;
      left: 1.5rem;
      top: 50%;
      transform: translateY(-50%);
      width: 14px;
      height: 14px;
      fill: none;
      stroke: var(--reso-gray-500);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      pointer-events: none;
    }
    .dd-sidebar-search kbd {
      position: absolute;
      right: 1.5rem;
      top: 50%;
      transform: translateY(-50%);
      font-size: 0.625rem;
      font-family: inherit;
      color: var(--reso-gray-500);
      background: var(--reso-gray-100);
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.1875rem;
      padding: 0.0625rem 0.375rem;
      pointer-events: none;
    }

    .dd-nav-resources { list-style: none; padding: 0; margin: 0; }
    .dd-nav-resource { margin-bottom: 0.125rem; }
    .dd-nav-resource-link {
      display: block;
      padding: 0.375rem 1rem;
      color: var(--reso-gray-700);
      text-decoration: none;
      font-weight: 600;
      transition: background 0.1s;
    }
    .dd-nav-resource-link:hover,
    .dd-nav-resource-link.active {
      background: var(--reso-blue-light);
      color: var(--reso-blue);
    }

    .dd-nav-groups, .dd-nav-subgroups {
      list-style: none;
      padding: 0;
      margin: 0;
      display: none;
    }
    .dd-nav-resource.expanded > .dd-nav-groups { display: block; }
    .dd-nav-group.expanded > .dd-nav-subgroups { display: block; }

    .dd-nav-group-link {
      display: block;
      padding: 0.25rem 1rem 0.25rem 1.75rem;
      color: var(--reso-gray-600);
      text-decoration: none;
      font-size: 0.75rem;
      transition: background 0.1s;
    }
    .dd-nav-group-link:hover { background: var(--reso-gray-100); color: var(--reso-blue); }
    .dd-nav-group-link.active { color: var(--reso-blue); font-weight: 700; background: var(--reso-gray-100); }
    .dd-nav-group.has-children > .dd-nav-group-link::after {
      content: '\\25B6';
      font-size: 0.75em;
      margin-left: 0.5rem;
      color: var(--reso-gray-500);
      transition: transform 0.15s;
      display: inline-block;
      vertical-align: middle;
    }
    .dd-nav-group.has-children.expanded > .dd-nav-group-link::after {
      transform: rotate(90deg);
      color: var(--reso-blue);
    }
    .dd-nav-subgroups .dd-nav-group-link { padding-left: 2.5rem; }
    .dd-nav-subgroups .dd-nav-subgroups .dd-nav-group-link { padding-left: 3.25rem; }

    /* Mobile sidebar */
    .dd-sidebar-toggle {
      display: none;
      position: fixed;
      bottom: 1rem;
      left: 1rem;
      z-index: 60;
      background: var(--reso-navy);
      color: white;
      border: none;
      border-radius: 50%;
      width: 48px;
      height: 48px;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(0,0,0,0.2);
      align-items: center;
      justify-content: center;
    }
    .dd-sidebar-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.3);
      z-index: 54;
    }

    @media (max-width: 768px) {
      .dd-sidebar {
        position: fixed;
        left: -280px;
        top: 64px;
        width: 280px;
        min-width: 0;
        z-index: 55;
        transition: left 0.2s ease;
        box-shadow: 4px 0 12px rgba(0,0,0,0.1);
      }
      .dd-sidebar.open { left: 0; }
      .dd-sidebar-toggle { display: flex; }
      .dd-sidebar-overlay.active { display: block; }
    }

    /* Content */
    .dd-content {
      flex: 1;
      min-width: 0;
      padding: 1.5rem 2rem;
      max-width: 1100px;
    }
    @media (max-width: 768px) {
      .dd-content { padding: 0 1rem 1rem; max-width: 100vw; }
      .dd-metadata-card { overflow-x: auto; }
      .dd-resource-grid { grid-template-columns: 1fr; }
    }

    /* Breadcrumb */
    .dd-breadcrumb { font-size: 0.8125rem; color: var(--reso-gray-500); margin-bottom: 1rem; }
    .dd-breadcrumb a { color: var(--reso-blue); text-decoration: none; }
    .dd-breadcrumb a:hover { text-decoration: underline; }
    .dd-breadcrumb-sep { margin: 0 0.375rem; color: var(--reso-gray-300); }

    /* Page header */
    .dd-page-header { margin-bottom: 0.75rem; }
    .dd-page-header h1 { font-size: 1.5rem; font-weight: 700; color: var(--reso-gray-800); display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
    .dd-page-subtitle { font-size: 0.875rem; color: var(--reso-gray-500); margin-top: 0.25rem; }
    .dd-page-legacy-value { font-size: 0.8125rem; color: var(--reso-gray-500); margin-top: 0.25rem; }
    .dd-page-legacy-value code { background: var(--reso-gray-100); padding: 0.125rem 0.375rem; border-radius: 0.25rem; font-size: 0.8125rem; }
    .dd-callout-label {
      display: block;
      font-size: 0.6875rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--reso-gray-500);
      margin-bottom: 0.25rem;
    }
    .dd-notes-callout {
      --dd-notes-bg: var(--reso-gray-50);
      background: var(--dd-notes-bg);
      border-left: 3px solid var(--reso-gray-300);
      padding: 0.75rem 1rem;
      margin-bottom: 1.5rem;
      font-size: 0.875rem;
      line-height: ${NOTES_AND_GUIDANCE_LINE_HEIGHT};
      color: var(--reso-gray-700);
      border-radius: 0 0.375rem 0.375rem 0;
    }
    .dd-notes-callout p { margin: 0 0 0.5rem; }
    .dd-notes-body > p:last-child { margin-bottom: 0; }
    .dd-notes-body { position: relative; }
    .dd-notes-callout.needs-toggle:not(.expanded) .dd-notes-body {
      max-height: ${NOTES_AND_GUIDANCE_CLAMP_LINES * NOTES_AND_GUIDANCE_LINE_HEIGHT}em;
      overflow: hidden;
    }
    .dd-notes-callout.needs-toggle:not(.expanded) .dd-notes-body::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: ${NOTES_AND_GUIDANCE_LINE_HEIGHT}em;
      background: linear-gradient(to bottom, transparent, var(--dd-notes-bg));
    }
    .dd-notes-toggle {
      display: none;
      margin-top: 0.25rem;
      padding: 0;
      background: none;
      border: none;
      color: var(--reso-blue);
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;
    }
    .dd-notes-callout.needs-toggle .dd-notes-toggle { display: inline; }
    .dd-notes-toggle:hover { text-decoration: underline; }
    .dd-notes-toggle:focus-visible { outline: 2px solid var(--reso-blue); outline-offset: 2px; border-radius: 2px; }
    .dd-notes-callout .dd-notes-footer { margin: 0.75rem 0 0; font-size: 0.75rem; color: var(--reso-gray-500); }
    .dd-notes-mail { color: var(--reso-blue); text-decoration: none; }
    .dd-notes-mail:hover { text-decoration: underline; }
    .dd-definition-callout {
      background: var(--reso-gray-50);
      border-left: 3px solid var(--reso-blue);
      padding: 0.75rem 1rem;
      margin-bottom: 1.5rem;
      font-size: 0.9375rem;
      line-height: 1.5;
      color: var(--reso-gray-700);
      border-radius: 0 0.375rem 0.375rem 0;
    }
    @media (max-width: 768px) {
      .dd-breadcrumb { margin-bottom: 0.5rem; }
      .dd-page-header { margin-bottom: 0.75rem; }
      .dd-page-header h1 { font-size: 1.25rem; }
      .dd-definition-callout {
        padding: 0.5rem 0.75rem; margin-bottom: 0.75rem; font-size: 0.875rem;
        position: relative;
      }
      .dd-callout-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .dd-definition-callout.expanded .dd-callout-text {
        -webkit-line-clamp: unset;
        overflow: visible;
      }
    }
    .dd-copy-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: none;
      border: none;
      padding: 0.25rem;
      cursor: pointer;
      color: var(--reso-gray-400);
      border-radius: 0.25rem;
      transition: color 0.15s, background 0.15s;
      flex-shrink: 0;
    }
    .dd-copy-btn:hover { color: var(--reso-blue); background: var(--reso-gray-100); }
    .dd-copy-btn.copied { color: var(--reso-green); }
    .dd-callout-toggle { display: none; }
    @media (max-width: 768px) {
      .dd-definition-callout.needs-toggle .dd-callout-toggle {
        display: inline;
        background: none;
        border: none;
        color: var(--reso-blue);
        font-size: 0.8125rem;
        cursor: pointer;
        padding: 0;
        margin-left: 0.25rem;
      }
    }
    .dd-search-norm { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; }

    /* Resource grid */
    .dd-resource-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 1rem;
      margin-top: 0.375rem;
    }
    .dd-resource-card {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.5rem;
      padding: 1rem 1.25rem;
      text-decoration: none;
      color: inherit;
      transition: box-shadow 0.15s, border-color 0.15s;
    }
    .dd-resource-card:hover { box-shadow: 0 4px 12px rgba(0,0,0,0.08); border-color: var(--reso-blue); }
    .dd-resource-card h3 { font-size: 0.9375rem; font-weight: 600; color: var(--reso-navy); }
    .dd-resource-desc { font-size: 0.75rem; color: var(--reso-gray-600); line-height: 1.4; margin-top: 0.25rem; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .dd-resource-count { font-size: 0.75rem; color: var(--reso-gray-500); margin-top: 0.375rem; }

    /* Fields table */
    .dd-fields-table-wrapper { padding-top: 0; }
    /* Hide the thead on xref tables — the sort pill labels replace it */
    .dd-group-heading {
      font-size: 1rem;
      font-weight: 600;
      color: var(--reso-navy);
      margin: 1.5rem 0 0.5rem;
      padding-bottom: 0.375rem;
      border-bottom: 2px solid var(--reso-gray-200);
      scroll-margin-top: calc(var(--sticky-thead-top, 180px) + 2.5rem);
    }
    .dd-group-heading:first-of-type { margin-top: 0; }
    .dd-group-label { font-weight: 400; color: var(--reso-gray-400); font-size: 0.875em; }
    .dd-group-depth-2 { font-size: 0.9375rem; border-bottom-width: 1px; }
    .dd-group-depth-3 { font-size: 0.875rem; border-bottom-width: 1px; }
    .dd-group-parent { color: var(--reso-gray-400); font-weight: 400; }
    .dd-group-sep { color: var(--reso-gray-500); font-weight: 500; font-size: 1.1em; }

    .dd-fields-table, .dd-lookups-table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 0.8125rem;
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.375rem;
      overflow: hidden;
      margin-bottom: 1rem;
    }
    .dd-fields-table th, .dd-fields-table td,
    .dd-lookups-table th, .dd-lookups-table td {
      padding: 0.5rem 0.75rem;
      text-align: left;
      border-bottom: 1px solid var(--reso-gray-100);
    }
    .dd-fields-table th, .dd-lookups-table th {
      background: var(--reso-gray-50);
      font-weight: 600;
      color: var(--reso-gray-600);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    /* Sticky column headers — always active */
    .dd-fields-table-wrapper .dd-fields-table {
      table-layout: fixed;
      overflow: visible;
      border-radius: 0;
      border: none;
    }
    /* Hide all table theads — sticky div header replaces them */
    .dd-fields-table-wrapper .dd-fields-table thead {
      display: none;
    }
    /* Sticky column header — uses a real table so column widths
       match the data table exactly (same layout engine). */
    .dd-sticky-col-headers {
      position: sticky;
      top: var(--sticky-thead-top, 180px);
      z-index: 12;
      background: var(--reso-gray-50);
      border-top: 1px solid var(--reso-gray-200);
      border-bottom: 1px solid var(--reso-gray-200);
      box-shadow: 0 1px 0 var(--reso-gray-200);
    }
    .dd-sticky-col-headers table {
      width: 100%;
      table-layout: fixed;
      border-collapse: separate;
      border-spacing: 0;
    }
    .dd-sticky-col-headers th {
      padding: 0.5rem 0.75rem;
      text-align: left;
    }
    .dd-sticky-col-headers th.dd-col-usage {
      text-align: center;
      font-weight: 600;
      color: var(--reso-gray-600);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    html.dark .dd-sticky-col-headers {
      background: var(--reso-gray-50);
      color: var(--reso-gray-500);
      border-bottom-color: var(--reso-gray-200);
    }
    .dd-fields-table-wrapper .dd-fields-table {
      table-layout: fixed;
    }
    /* Mobile group indicator — sticky chip below column headers */
    .dd-mobile-group-indicator {
      display: none;
      position: sticky;
      top: calc(var(--sticky-thead-top, 180px) + 1.75rem);
      z-index: 4;
      background: var(--reso-navy);
      color: white;
      font-size: 0.6875rem;
      font-weight: 600;
      padding: 0.25rem 0.625rem;
      border-radius: 0 0 0.375rem 0.375rem;
      width: fit-content;
      margin: 0 auto -0.5rem;
      box-shadow: 0 2px 4px rgba(0,0,0,0.15);
      letter-spacing: 0.02em;
      pointer-events: none;
      transition: opacity 0.15s;
    }
    @media (max-width: 768px) {
      /* Hide Type/Usage columns on mobile for resource field tables.
         No overflow-x on ancestors — sticky thead requires it.
         Lookup and xref tables have their own scrolling wrapper. */
      /* Resource field tables: hide Type + Usage (cols 3-4) */
      .dd-fields-table:not(.dd-xref-table):not(.dd-lookup-table) th:nth-child(n+3),
      .dd-fields-table:not(.dd-xref-table):not(.dd-lookup-table) td:nth-child(n+3) { display: none; }
      .dd-fields-table:not(.dd-xref-table):not(.dd-lookup-table) colgroup col:nth-child(n+3) { width: 0 !important; }
      .dd-fields-table:not(.dd-xref-table):not(.dd-lookup-table) colgroup col:first-child { width: 30% !important; }
      /* Xref tables: hide Type + Usage (cols 4-5), keep Resource + Field + Definition */
      .dd-xref-table th:nth-child(n+4),
      .dd-xref-table td:nth-child(n+4) { display: none; }
      .dd-xref-table colgroup col:nth-child(n+4) { width: 0 !important; }
      .dd-field-def { max-width: none; }
      .dd-fields-table-wrapper { max-width: 100vw; }
      /* Lookup and xref tables scroll horizontally */
      .dd-lookups-table-wrapper { overflow-x: auto; -webkit-overflow-scrolling: touch; }
      .dd-lookups-table { min-width: 500px; }
      /* Lookup value tables: the Status column holds a badge, so it is sized to the widest one ("Deprecated"), not
         12% of the table, which is 44px on a 400px screen and pushed the badge past the edge. */
      .dd-lookup-table colgroup col:last-child { width: 5.75rem !important; }
      .dd-lookup-table th, .dd-lookup-table td { padding-left: 0.5rem; padding-right: 0.5rem; }
      /* On mobile: hide sticky div headers, show native theads instead */
      .dd-sticky-col-headers {
        display: none !important;
      }
      .dd-fields-table-wrapper .dd-fields-table thead,
      .dd-lookups-table thead {
        display: table-header-group;
      }
      .dd-fields-table-wrapper .dd-fields-table th,
      .dd-lookups-table th {
        position: sticky;
        top: var(--sticky-thead-top, 80px);
        z-index: 5;
        background: var(--reso-gray-50);
        box-shadow: 0 1px 0 var(--reso-gray-200);
      }
      /* Progressive collapse on version landing pages only.
         Resource pages are already lean — no collapse needed. */
      .dd-condensed-title { display: none; }
      .dd-resource-sticky.scrolled .dd-condensed-title { display: block; }
      .dd-resource-sticky.scrolled .dd-page-header,
      .dd-resource-sticky.scrolled .dd-definition-callout,
      .dd-resource-sticky.scrolled .dd-page-subtitle,
      .dd-resource-sticky.scrolled .dd-breadcrumb { display: none; }
      .dd-resource-sticky.scrolled .dd-toolbar { margin-top: 0; margin-bottom: 0; }
      /* Compact toolbar on mobile: hide sort label, icon-only group toggle */
      .dd-sort-controls .dd-sort-label { display: none; }
      .dd-group-toggle .dd-group-label-text { display: none; }
      .dd-group-toggle {
        padding: 0.25rem 0.375rem !important;
        font-size: 0 !important;
        line-height: 1;
      }
      /* When grouped: show list icon (click to flatten). When flat: show group icon (click to group) */
      .dd-group-toggle.active .dd-icon-list { display: inline-block; }
      .dd-group-toggle:not(.active) .dd-icon-group { display: inline-block; }
      /* Hide mobile group indicator — sticky column headers suffice */
      .dd-fields-table-wrapper.dd-grouped .dd-mobile-group-indicator {
        display: none;
      }
    }
    .dd-fields-table tbody tr:nth-child(even), .dd-lookups-table tbody tr:nth-child(even) {
      background: rgba(0, 0, 0, 0.04);
    }
    .dd-fields-table tbody tr:hover, .dd-lookups-table tbody tr:hover {
      background: var(--reso-blue-light);
    }

    .dd-field-link { color: var(--reso-blue); text-decoration: none; font-weight: 600; }
    .dd-field-link:hover { text-decoration: underline; }
    /* first-column links in any fields/lookups table follow dd-field-link, so a bare anchor never renders browser-blue */
    .dd-fields-table td:first-child > a, .dd-lookups-table td:first-child > a { color: var(--reso-blue); text-decoration: none; font-weight: 600; }
    .dd-fields-table td:first-child > a:hover, .dd-lookups-table td:first-child > a:hover { text-decoration: underline; }
    .dd-field-standard-name {
      font-size: 0.6875rem;
      color: var(--reso-gray-500);
      font-family: 'SFMono-Regular', Consolas, monospace;
      overflow-wrap: anywhere; /* a long identifier wraps within the Field column rather than overflowing under the definition */
      margin-top: 0.125rem;
    }
    @media (max-width: 768px) {
      .dd-field-standard-name {
        max-width: 120px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
    .dd-field-def { color: var(--reso-gray-600); max-width: 400px; word-wrap: break-word; overflow-wrap: break-word; }
    .dd-xref-resource { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .dd-more-link { color: var(--reso-blue); text-decoration: none; font-size: 0.75rem; }
    .dd-more-link:hover { text-decoration: underline; }

    .dd-type-badge {
      display: inline-block;
      padding: 0.125rem 0.5rem;
      border-radius: 9999px;
      font-size: 0.6875rem;
      font-weight: 600;
      background: var(--reso-gray-100);
      color: var(--reso-gray-600);
      white-space: nowrap;
    }

    /* Usage */
    .dd-usage {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 0.25rem 0.75rem;
      align-items: center;
    }
    .dd-usage-label { font-size: 0.75rem; font-weight: 600; color: var(--reso-gray-500); text-transform: uppercase; }
    .dd-usage-value { font-size: 1rem; font-weight: 700; color: var(--reso-gray-800); }
    .dd-usage-na .dd-usage-value { color: var(--reso-gray-400); }
    .dd-usage-note { grid-column: 1 / -1; font-size: 0.75rem; color: var(--reso-gray-400); font-style: italic; margin-top: 0.25rem; }
    .dd-usage-badge { font-size: 0.75rem; font-weight: 600; color: var(--reso-green); display: inline-block; text-align: center; }
    .dd-usage-badge-na { color: var(--reso-gray-400); }
    .dd-col-usage, .dd-fields-table .dd-col-usage, .dd-lookups-table .dd-col-usage { text-align: center; }

    .dd-usage-detail { font-size: 0.75rem; color: var(--reso-gray-400); grid-column: 1 / -1; }
    html.dark .dd-usage-detail { color: #718096; }

    /* Metadata card */
    .dd-metadata-card {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.5rem;
      padding: 1.25rem;
      margin-bottom: 1rem;
    }
    .dd-metadata-card h2 {
      font-size: 0.875rem;
      font-weight: 700;
      color: var(--reso-navy);
      margin-bottom: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .dd-metadata-card h3 { font-size: 0.8125rem; font-weight: 600; color: var(--reso-gray-600); margin-bottom: 0.5rem; }

    .dd-metadata-table { width: 100%; border-collapse: collapse; font-size: 0.8125rem; }
    .dd-hint { position: relative; cursor: help; border-bottom: 1px dotted var(--reso-gray-400); }
    .dd-hint:focus-visible { outline: 2px solid var(--reso-blue); outline-offset: 2px; border-radius: 2px; }
    .dd-hint-text {
      position: absolute; left: 0; top: calc(100% + 0.375rem); z-index: 20;
      width: 16rem; max-width: 70vw; padding: 0.5rem 0.625rem; border-radius: 0.375rem;
      background: var(--reso-gray-900); color: var(--reso-gray-50);
      font-size: 0.75rem; font-weight: 400; line-height: 1.4; text-transform: none; letter-spacing: 0; white-space: normal;
      visibility: hidden; opacity: 0; transition: opacity 0.12s;
    }
    .dd-hint:hover .dd-hint-text, .dd-hint:focus .dd-hint-text { visibility: visible; opacity: 1; }
    @media (prefers-reduced-motion: reduce) { .dd-hint-text { transition: none; } }
    .dd-metadata-table th {
      text-align: left;
      padding: 0.375rem 0.75rem 0.375rem 0;
      color: var(--reso-gray-500);
      font-weight: 600;
      white-space: nowrap;
      vertical-align: top;
      width: 160px;
    }
    .dd-metadata-table th small { display: block; font-size: 0.625rem; font-weight: 400; color: var(--reso-gray-400); text-transform: none; letter-spacing: 0; margin-top: 0.0625rem; }
    .dd-metadata-table td { padding: 0.375rem 0; color: var(--reso-gray-700); vertical-align: top; }
    .dd-metadata-table td .dd-copy-btn { vertical-align: middle; margin-left: 0.25rem; }
    .dd-metadata-table tr { border-bottom: 1px solid var(--reso-gray-100); }

    .dd-meta-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0 2rem;
    }
    @media (max-width: 768px) {
      .dd-meta-grid { grid-template-columns: 1fr; }
    }
    .dd-meta-grid .dd-metadata-table { width: 100%; }

    .dd-no-enums p { font-size: 0.8125rem; color: var(--reso-gray-500); font-style: italic; }

    /* Collapsible panels */
    .dd-collapsible {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.5rem;
      margin-bottom: 1rem;
      overflow: hidden;
    }
    .dd-collapsible-toggle {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      padding: 0.75rem 1.25rem;
      background: var(--reso-gray-50);
      border: none;
      cursor: pointer;
      font-size: 0.875rem;
      font-weight: 700;
      color: var(--reso-navy);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .dd-collapsible-toggle:hover { background: var(--reso-gray-100); }
    .dd-toggle-icon { font-size: 1.25rem; font-weight: 400; color: var(--reso-gray-400); transition: transform 0.15s; }
    .dd-collapsible.open .dd-toggle-icon { transform: rotate(45deg); }
    .dd-collapsible-content { display: none; padding: 1rem 1.25rem; }
    .dd-collapsible.open .dd-collapsible-content { display: block; }

    /* Sticky resource header */
    .dd-resource-sticky {
      position: sticky;
      top: 64px;
      z-index: 10;
      background: var(--reso-gray-50);
      margin: -1.5rem -2rem 0;
      padding: 1.5rem 2rem 0.25rem;
      display: flow-root;
    }
    @media (max-width: 768px) {
      .dd-resource-sticky { margin: 0; padding: 0.25rem 0 0.625rem; }
      .dd-sort-controls { gap: 0.25rem; margin-bottom: 0; }
      .dd-group-toggle { margin-left: auto; padding: 0.25rem 0.5rem; font-size: 0.6875rem; }
    }
    html.dark .dd-resource-sticky { background: var(--reso-gray-50); }

    /* Sticky header for field/lookup detail pages */
    .dd-detail-sticky {
      position: sticky;
      top: 64px;
      z-index: 10;
      background: var(--reso-gray-50);
      margin: -1.5rem -2rem 0;
      padding: 1.5rem 2rem 0.5rem;
    }
    @media (max-width: 768px) {
      .dd-detail-sticky { margin: 0; padding: 0.25rem 0 0.5rem; }
    }
    html.dark .dd-detail-sticky { background: var(--reso-gray-50); }

    /* Toolbar: filter left, sort right, single row on desktop,
       stacked on mobile. Wrap filter + sort in <div class="dd-toolbar">. */
    .dd-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-top: 0.5rem;
      margin-bottom: 0.5rem;
      flex-wrap: wrap;
    }
    @media (max-width: 768px) {
      .dd-toolbar { gap: 0.5rem; }
      .dd-table-filter input { max-width: none; }
    }
    .dd-table-filter {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex: 1;
      min-width: 0;
    }
    .dd-table-filter input {
      flex: 1;
      max-width: 320px;
      padding: 0.375rem 0.625rem;
      font-size: 0.8125rem;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.375rem;
      background: white;
      color: var(--reso-gray-800);
      outline: none;
    }
    .dd-table-filter input:focus { border-color: var(--reso-blue); box-shadow: 0 0 0 2px rgba(0,126,158,0.15); }
    .dd-table-filter input::placeholder { color: var(--reso-gray-400); }
    html.dark .dd-table-filter input { background: var(--reso-gray-100); color: var(--reso-gray-600); border-color: var(--reso-gray-300); }
    html.dark .dd-table-filter input::placeholder { color: var(--reso-gray-400); }
    .dd-table-filter-count { font-size: 0.75rem; color: var(--reso-gray-400); white-space: nowrap; }
    .dd-sort-controls {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .dd-sort-controls .dd-sort-label {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--reso-gray-500);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .dd-sort-pill {
      display: inline-flex;
      align-items: center;
      padding: 0.3125rem 0.625rem;
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.375rem;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--reso-gray-600);
      background: transparent;
      cursor: pointer;
      text-decoration: none;
      transition: border-color 0.15s, color 0.15s, background 0.15s;
      line-height: 1.2;
    }
    .dd-sort-pill:hover { border-color: var(--reso-blue); color: var(--reso-blue); }
    .dd-sort-pill.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    .dd-sort-pill .dd-sort-arrow { margin-left: 0.25rem; font-size: 0.5rem; }
    .dd-group-toggle {
      margin-left: auto;
      display: inline-flex; align-items: center; gap: 0.25rem;
      padding: 0.3125rem 0.625rem; border: 1px solid var(--reso-gray-300);
      border-radius: 0.375rem; font-size: 0.75rem; font-weight: 600;
      color: var(--reso-gray-600); background: transparent; cursor: pointer;
      transition: border-color 0.15s, color 0.15s, background 0.15s;
      line-height: 1.2;
    }
    .dd-group-toggle .dd-group-icon { display: none; }
    /* When grouped (active): show list icon. When ungrouped: show group icon */
    .dd-group-toggle .dd-icon-list { display: none; }
    .dd-group-toggle .dd-icon-group { display: none; }
    .dd-group-toggle:hover { border-color: var(--reso-blue); color: var(--reso-blue); }
    .dd-group-toggle.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    /* Mobile sort dropdown — hidden on desktop */
    .dd-sort-select, .dd-sort-dir-btn, .dd-sort-mobile-label { display: none; }
    @media (max-width: 1024px) {
      .dd-sort-pill { display: none; }
      .dd-sort-controls .dd-sort-label { display: none; }
      .dd-sort-mobile-label {
        display: inline-flex;
        align-items: center;
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--reso-gray-500);
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      .dd-sort-select {
        display: inline-block;
        font-size: 0.75rem;
        font-weight: 600;
        padding: 0.25rem 0.375rem;
        border: 1px solid var(--reso-gray-300);
        border-radius: 0.375rem;
        background: white;
        color: var(--reso-gray-700);
        cursor: pointer;
      }
      html.dark .dd-sort-select { background: var(--reso-gray-100); color: var(--reso-gray-700); border-color: var(--reso-gray-300); }
      .dd-sort-dir-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 0.625rem;
        width: 1.5rem;
        height: 1.5rem;
        border: 1px solid var(--reso-gray-300);
        border-radius: 0.375rem;
        background: white;
        color: var(--reso-gray-600);
        cursor: pointer;
        padding: 0;
      }
      html.dark .dd-sort-dir-btn { background: var(--reso-gray-100); color: var(--reso-gray-700); border-color: var(--reso-gray-300); }
    }

    /* Badge */
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 0.25rem 0.75rem;
      border-radius: 9999px;
      font-size: 0.75rem;
      font-weight: 600;
      white-space: nowrap;
    }
    .badge-orange { background: var(--reso-orange); color: white; }
    .badge-green { background: var(--reso-green); color: white; }

    /* Sidebar sections — collapsible accordion */
    .dd-sidebar-section { margin-bottom: 0; border-bottom: 1px solid var(--reso-gray-200); }
    .dd-sidebar-section-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.625rem 1rem;
      font-size: 0.625rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--reso-gray-500);
      cursor: pointer;
      user-select: none;
    }
    .dd-sidebar-section-title:hover { color: var(--reso-blue); }
    .dd-sidebar-section-title .dd-section-arrow {
      font-size: 0.5rem;
      transition: transform 0.2s;
    }
    .dd-sidebar-section:not(.expanded) .dd-section-arrow { transform: rotate(-90deg); }
    .dd-sidebar-section:not(.expanded) > .dd-nav-resources { display: none; }

    .dd-infographic { width: 100%; min-height: 70vh; border: 0; display: block; }
    /* About pages */
    .dd-about-section { margin-bottom: 2rem; }
    .dd-about-section h2 {
      font-size: 1.125rem;
      font-weight: 700;
      color: var(--reso-gray-800);
      margin-bottom: 0.75rem;
      padding-bottom: 0.5rem;
      border-bottom: 2px solid var(--reso-gray-200);
    }
    .dd-about-section h3 {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--reso-gray-700);
      margin: 1rem 0 0.5rem;
    }
    .dd-about-section p {
      font-size: 0.875rem;
      color: var(--reso-gray-700);
      line-height: 1.7;
      margin-bottom: 0.75rem;
    }
    .dd-about-section ul, .dd-about-section ol {
      font-size: 0.875rem;
      color: var(--reso-gray-700);
      line-height: 1.7;
      margin: 0 0 0.75rem 1.5rem;
    }
    .dd-about-section li { margin-bottom: 0.25rem; }

    .dd-def-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }
    .dd-def-item {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.5rem;
      padding: 1rem 1.25rem;
    }
    html.dark .dd-def-item { background: var(--reso-gray-100); border-color: var(--reso-gray-200); }
    .dd-def-item dt {
      font-size: 0.8125rem;
      font-weight: 700;
      color: var(--reso-navy);
      margin-bottom: 0.25rem;
    }
    html.dark .dd-def-item dt { color: #90cdf4; }
    .dd-def-item dd {
      font-size: 0.8125rem;
      color: var(--reso-gray-600);
      line-height: 1.6;
      margin: 0;
    }
    .dd-def-item .dd-def-values {
      display: flex;
      flex-wrap: wrap;
      gap: 0.375rem;
      margin-top: 0.375rem;
    }
    .dd-def-item .dd-def-tag {
      display: inline-block;
      padding: 0.125rem 0.5rem;
      border-radius: 9999px;
      font-size: 0.6875rem;
      font-weight: 500;
      background: var(--reso-gray-100);
      color: var(--reso-gray-600);
    }
    html.dark .dd-def-item .dd-def-tag { background: var(--reso-gray-200); }

    .dd-about-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.8125rem;
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.375rem;
      overflow: hidden;
      margin-bottom: 1rem;
    }
    html.dark .dd-about-table { background: var(--reso-gray-100); border-color: var(--reso-gray-200); }
    html.dark .dd-about-table th { background: var(--reso-gray-50); color: var(--reso-gray-500); }
    html.dark .dd-about-table td { color: var(--reso-gray-600); }
    html.dark .dd-about-table th, html.dark .dd-about-table td { border-bottom-color: var(--reso-gray-200); }
    html.dark .dd-about-table a { color: #63b3ed; }
    .dd-about-table th, .dd-about-table td {
      padding: 0.5rem 0.75rem;
      text-align: left;
      border-bottom: 1px solid var(--reso-gray-100);
    }
    .dd-about-table th {
      background: var(--reso-gray-50);
      font-weight: 600;
      color: var(--reso-gray-600);
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .dd-about-table tbody tr:hover { background: var(--reso-blue-light); }
    .dd-about-table a { color: var(--reso-blue); text-decoration: none; font-weight: 600; }
    .dd-about-table a:hover { text-decoration: underline; }

    .dd-about-cards {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 1rem;
      margin-bottom: 1rem;
    }
    .dd-about-card {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.5rem;
      padding: 1rem 1.25rem;
      text-decoration: none;
      color: inherit;
      transition: box-shadow 0.15s, border-color 0.15s;
    }
    .dd-about-card:hover { box-shadow: 0 4px 12px rgba(0,0,0,0.08); border-color: var(--reso-blue); }
    html.dark .dd-about-card { background: var(--reso-gray-100); border-color: var(--reso-gray-200); }
    .dd-about-card h3 { font-size: 0.9375rem; font-weight: 600; color: var(--reso-navy); margin: 0 0 0.25rem; }
    html.dark .dd-about-card h3 { color: #edf2f7; }
    .dd-about-card p { font-size: 0.75rem; color: var(--reso-gray-600); line-height: 1.4; margin: 0; }

    /* Fast Track Mapping Workflow (About). Two ladders of yes/no questions: the spine runs down the
       question column and each yes branches right to its outcome. Below 40rem of its own width the
       ladder stacks, with the spine on the left and each outcome indented beside it. */
    .dd-ftw {
      --ftw-line: var(--reso-navy);
      --ftw-q-ink: var(--reso-navy);
      --ftw-surface: #fff;
      --ftw-dd-bg: var(--reso-navy);
      --ftw-dd-ink: #fff;
      --ftw-stop: #b5412f;
      --ftw-keep: #0c7d62;
      --ftw-ft: #6b4fc0;
      --ftw-chip-ink: #fff;
      --ftw-q: 15rem;
      --ftw-yes: 3rem;
      container-type: inline-size;
    }
    html.dark .dd-ftw {
      --ftw-line: #90a4c8;
      --ftw-q-ink: #e2e8f0;
      --ftw-surface: var(--reso-gray-100);
      --ftw-dd-bg: #355a96;
      --ftw-stop: #e8644d;
      --ftw-keep: #16a98c;
      --ftw-ft: #9878f0;
      --ftw-chip-ink: #1a202c;
    }
    /* The site header is sticky, so a jump to a section stops below it rather than under it. */
    .dd-ftw [id] { scroll-margin-top: calc(64px + 1rem); }
    .dd-ftw-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    .dd-ftw-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1.5rem; margin: 0.75rem 0 1.25rem; font-size: 0.8125rem; color: var(--reso-gray-600); }
    .dd-ftw-legend > span { display: inline-flex; align-items: center; gap: 0.5rem; }
    .dd-ftw-pill { display: inline-block; font-family: 'SFMono-Regular', Consolas, monospace; font-size: 0.8125rem; line-height: 1.2; padding: 0.25rem 0.5rem; border-radius: 5px; white-space: nowrap; text-decoration: none; }
    .dd-ftw-loc { border: 1.5px dashed var(--reso-gray-500); color: var(--reso-gray-700); background: var(--ftw-surface); }
    .dd-ftw-no { text-decoration: line-through; text-decoration-thickness: 2px; text-decoration-color: var(--ftw-stop); color: var(--reso-gray-600); }
    .dd-ftw-dd { background: var(--ftw-dd-bg); color: var(--ftw-dd-ink); border: 1.5px solid var(--ftw-dd-bg); }
    a.dd-ftw-dd:hover, a.dd-ftw-dd:focus-visible { text-decoration: underline; }
    .dd-ftw-op { color: var(--reso-gray-500); font-weight: 600; }
    .dd-ftw-start { max-width: 34rem; margin: 0 auto; padding: 1rem 1.25rem; border-radius: 10px; text-align: center; background: var(--ftw-dd-bg); color: var(--ftw-dd-ink); }
    .dd-ftw-start strong { display: block; font-size: 1.0625rem; }
    .dd-ftw-start > span { display: block; font-size: 0.875rem; opacity: 0.85; margin-top: 0.15rem; }
    .dd-ftw-start nav { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem; margin-top: 0.75rem; }
    .dd-ftw-start nav a { color: var(--ftw-dd-ink); border: 1px solid rgba(255,255,255,0.45); border-radius: 999px; padding: 0.25rem 0.75rem; font-size: 0.8125rem; text-decoration: none; }
    .dd-ftw-start nav a:hover, .dd-ftw-start nav a:focus-visible { background: rgba(255,255,255,0.14); }
    .dd-ftw-ladder { margin-top: 0.75rem; }
    .dd-ftw-step { display: grid; grid-template-columns: var(--ftw-q) var(--ftw-yes) minmax(0, 1fr); align-items: center; }
    .dd-ftw-qcol { align-self: stretch; display: flex; align-items: center; background: linear-gradient(var(--ftw-line), var(--ftw-line)) center / 2px 100% no-repeat; }
    .dd-ftw-step:first-child .dd-ftw-qcol { background-size: 2px 50%; background-position: center bottom; }
    .dd-ftw-q { position: relative; width: 100%; padding: 0.75rem 1rem; border: 2px solid var(--ftw-line); border-radius: 10px; background: var(--ftw-surface); }
    .dd-ftw-q strong { display: block; color: var(--ftw-q-ink); font-size: 0.9375rem; line-height: 1.35; text-wrap: balance; }
    .dd-ftw-q span { display: block; color: var(--reso-gray-600); font-size: 0.8125rem; line-height: 1.4; margin-top: 0.25rem; }
    .dd-ftw-yes { position: relative; height: 2px; margin-right: 0.65rem; background: var(--ftw-line); }
    .dd-ftw-yes::after { content: ""; position: absolute; right: -10px; top: -6px; border: 7px solid transparent; border-left: 10px solid var(--ftw-line); border-right-width: 0; }
    .dd-ftw-yes b, .dd-ftw-next b { position: absolute; font-size: 0.6875rem; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ftw-q-ink); }
    .dd-ftw-yes b { left: 50%; top: -1.3rem; transform: translateX(-50%); }
    .dd-ftw-next { position: relative; height: 2.75rem; background: linear-gradient(var(--ftw-line), var(--ftw-line)) calc(var(--ftw-q) / 2 - 1px) 0 / 2px 100% no-repeat; }
    .dd-ftw-next.has-note { height: 3.75rem; }
    .dd-ftw-next b { left: calc(var(--ftw-q) / 2 + 0.6rem); top: 50%; transform: translateY(-50%); }
    .dd-ftw-note { position: absolute; left: calc(var(--ftw-q) / 2 + 2.75rem); right: 0; top: 50%; transform: translateY(-50%); font-size: 0.8125rem; line-height: 1.4; color: var(--reso-gray-600); }
    .dd-ftw-next + .dd-ftw-step .dd-ftw-q::before { content: ""; position: absolute; left: calc(50% - 7px); top: -12px; border: 7px solid transparent; border-top: 10px solid var(--ftw-line); border-bottom-width: 0; }
    .dd-ftw-next + .dd-ftw-end .dd-ftw-card::before { content: ""; position: absolute; left: calc(var(--ftw-q) / 2 - 8.5px); top: -12px; border: 7px solid transparent; border-top: 10px solid var(--ftw-line); border-bottom-width: 0; }
    .dd-ftw-card { position: relative; padding: 0.875rem 1rem 1rem; border: 1.5px solid var(--reso-gray-200); border-radius: 10px; background: var(--ftw-surface); }
    .dd-ftw-card.dd-ftw-stop { border-color: color-mix(in srgb, var(--ftw-stop) 45%, var(--reso-gray-200)); }
    .dd-ftw-card.dd-ftw-keep { border-color: color-mix(in srgb, var(--ftw-keep) 45%, var(--reso-gray-200)); }
    .dd-ftw-card.dd-ftw-ft { border-color: color-mix(in srgb, var(--ftw-ft) 55%, var(--reso-gray-200)); background: color-mix(in srgb, var(--ftw-ft) 7%, var(--ftw-surface)); }
    .dd-ftw-tag { display: inline-block; padding: 0.2rem 0.5rem; border-radius: 4px; font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ftw-chip-ink); }
    .dd-ftw-stop .dd-ftw-tag { background: var(--ftw-stop); }
    .dd-ftw-keep .dd-ftw-tag { background: var(--ftw-keep); }
    .dd-ftw-ft .dd-ftw-tag { background: var(--ftw-ft); }
    .dd-ftw .dd-ftw-card h3, .dd-ftw .dd-ftw-rule h3 { font-size: 1rem; line-height: 1.3; margin: 0.5rem 0 0.25rem; color: var(--reso-gray-800); text-wrap: balance; }
    .dd-ftw .dd-ftw-rule h3 { margin-top: 0; }
    .dd-ftw .dd-ftw-card p, .dd-ftw .dd-ftw-rule p { font-size: 0.875rem; line-height: 1.5; margin: 0 0 0.5rem; }
    .dd-ftw .dd-ftw-card p:last-child, .dd-ftw .dd-ftw-rule p:last-child { margin-bottom: 0; }
    .dd-ftw-exs { display: grid; gap: 0.5rem; margin-top: 0.625rem; }
    .dd-ftw-ex { padding: 0.5rem 0.625rem; border-radius: 7px; background: var(--reso-gray-50); }
    .dd-ftw-ex-k { margin-bottom: 0.375rem; font-family: 'SFMono-Regular', Consolas, monospace; font-size: 0.75rem; color: var(--reso-gray-600); }
    .dd-ftw-ex-k a { color: inherit; }
    .dd-ftw-ex-k em { margin-left: 0.5rem; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-style: normal; font-size: 0.625rem; letter-spacing: 0.08em; text-transform: uppercase; }
    .dd-ftw-ex-v { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
    .dd-ftw-ex-c { margin-top: 0.375rem; font-size: 0.8125rem; line-height: 1.45; color: var(--reso-gray-600); }
    .dd-ftw-rules { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
    .dd-ftw-rule { padding: 0.875rem 1rem; border: 1px solid var(--reso-gray-200); border-radius: 10px; background: var(--ftw-surface); }
    .dd-ftw .dd-ftw-source { margin-top: 1rem; font-size: 0.75rem; color: var(--reso-gray-500); }
    @container (max-width: 40rem) {
      .dd-ftw-step { grid-template-columns: 2.5rem minmax(0, 1fr); grid-template-areas: "q q" "spine yes" "spine card"; align-items: stretch; }
      .dd-ftw-step::before { content: ""; grid-area: spine; justify-self: center; width: 2px; background: var(--ftw-line); }
      .dd-ftw-qcol { grid-area: q; background: none; }
      .dd-ftw-step:first-child .dd-ftw-qcol { background: none; }
      .dd-ftw-yes { grid-area: yes; width: 2px; height: 1.5rem; margin: 0 0 0.75rem 1.25rem; }
      .dd-ftw-yes::after { right: auto; left: -6px; top: auto; bottom: -10px; border: 7px solid transparent; border-top: 10px solid var(--ftw-line); border-bottom-width: 0; }
      .dd-ftw-yes b { left: 0.75rem; top: 50%; transform: translateY(-50%); }
      .dd-ftw-step > .dd-ftw-card { grid-area: card; }
      .dd-ftw-next { background-position: calc(1.25rem - 1px) 0; }
      .dd-ftw-next.has-note { height: 4.5rem; }
      .dd-ftw-next b { left: 2rem; }
      .dd-ftw-note { left: 4.25rem; }
      .dd-ftw-next + .dd-ftw-step .dd-ftw-q::before { left: calc(1.25rem - 9px); }
      .dd-ftw-next + .dd-ftw-end .dd-ftw-card::before { left: calc(1.25rem - 8.5px); }
      .dd-ftw-rules { grid-template-columns: minmax(0, 1fr); }
    }

    .dd-callout {
      background: var(--reso-blue-light);
      border-left: 4px solid var(--reso-blue);
      border-radius: 0 0.375rem 0.375rem 0;
      padding: 0.75rem 1rem;
      margin-bottom: 1rem;
      font-size: 0.8125rem;
      color: var(--reso-gray-700);
    }
    .dd-callout strong { color: var(--reso-gray-800); }

    /* Heading anchor links — appear on hover, click to copy permalink */
    .dd-heading-anchor {
      opacity: 0;
      margin-left: 0.375rem;
      color: var(--reso-gray-300);
      text-decoration: none;
      font-weight: 400;
      transition: opacity 0.15s;
      cursor: pointer;
      font-size: 0.75em;
      vertical-align: middle;
    }
    h1:hover .dd-heading-anchor,
    h2:hover .dd-heading-anchor,
    h3:hover .dd-heading-anchor,
    h4:hover .dd-heading-anchor { opacity: 1; }
    .dd-heading-anchor:hover { color: var(--reso-blue); }
    html.dark .dd-heading-anchor { color: var(--reso-gray-600); }
    html.dark .dd-heading-anchor:hover { color: var(--reso-blue); }

    /* Code block copy button */
    .dd-code-wrapper { position: relative; }
    .dd-code-copy {
      position: absolute;
      top: 0.375rem;
      right: 0.375rem;
      background: rgba(255,255,255,0.1);
      border: 1px solid rgba(255,255,255,0.2);
      border-radius: 0.25rem;
      color: var(--reso-gray-400);
      cursor: pointer;
      padding: 0.25rem 0.5rem;
      font-size: 0.6875rem;
      font-family: inherit;
      transition: background 0.15s, color 0.15s;
      opacity: 0;
      z-index: 1;
    }
    .dd-code-wrapper:hover .dd-code-copy { opacity: 1; }
    .dd-code-copy:hover { background: var(--reso-blue); color: white; border-color: var(--reso-blue); }
    .dd-code-copy.copied { background: var(--reso-green); color: white; border-color: var(--reso-green); }`;
}

// The search box's exact-name ordering (search-ranking.mjs), written into
// each script with the resource usage shares it ranks by.
const searchOrderJS = searchOrder => `    var SEARCH_ORDER_OPTIONS = ${JSON.stringify(searchOrder)};
    var orderSearchResults = ${orderSearchResults.toString()};
`;

function getPageJS(searchOrder) {
  return `${searchOrderJS(searchOrder)}    document.addEventListener('DOMContentLoaded', function() {
      // ── Heading anchor links ──────────────────────────────────
      // Auto-generate id attributes and insert a link icon on every
      // h1, h2, h3, h4 inside the main content area. Clicking the
      // icon copies the permalink to the clipboard.
      var contentArea = document.querySelector('.dd-content') || document.querySelector('main') || document.body;
      var headings = contentArea.querySelectorAll('h1, h2, h3, h4');
      var slugCounts = {};
      headings.forEach(function(h) {
        // Skip headings inside nav, header, cards, or sidebar
        if (h.closest('.site-header, .dd-sidebar, .dd-resource-card, .dd-nav-resource')) return;
        var text = h.textContent.trim();
        var slug = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (!slug) return;
        if (slugCounts[slug]) { slugCounts[slug]++; slug += '-' + slugCounts[slug]; }
        else { slugCounts[slug] = 1; }
        if (!h.id) h.id = slug;
        var anchor = document.createElement('a');
        anchor.className = 'dd-heading-anchor';
        anchor.href = '#' + h.id;
        anchor.innerHTML = '#';
        anchor.title = 'Copy link';
        anchor.addEventListener('click', function(e) {
          e.preventDefault();
          var url = window.location.origin + window.location.pathname + '#' + h.id;
          navigator.clipboard.writeText(url).then(function() {
            history.replaceState(null, '', '#' + h.id);
            anchor.innerHTML = '\\u2713';
            setTimeout(function() { anchor.innerHTML = '#'; }, 1200);
          });
        });
        h.appendChild(anchor);
      });

      // ── Code block copy buttons ───────────────────────────────
      // Wrap every <pre> in a .dd-code-wrapper and add a copy button.
      var pres = document.querySelectorAll('pre');
      pres.forEach(function(pre) {
        if (pre.parentElement.classList.contains('dd-code-wrapper')) return;
        var wrapper = document.createElement('div');
        wrapper.className = 'dd-code-wrapper';
        pre.parentElement.insertBefore(wrapper, pre);
        wrapper.appendChild(pre);
        var btn = document.createElement('button');
        btn.className = 'dd-code-copy';
        btn.textContent = 'Copy';
        btn.type = 'button';
        btn.addEventListener('click', function() {
          var code = pre.querySelector('code') || pre;
          navigator.clipboard.writeText(code.textContent).then(function() {
            btn.textContent = 'Copied!';
            btn.classList.add('copied');
            setTimeout(function() { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1200);
          });
        });
        wrapper.appendChild(btn);
      });

      var currentVersion = document.body.dataset.version;
      var activeFilter = currentVersion;
      var pfUI = null;
      var searchEl = document.getElementById('search');
      var modalEl = document.getElementById('searchModal');
      var countEl = null;
      var filtersEl = null;
      var ddCustomInput = null;

      var observer = null;

      function initPagefind() {
        pfUI = new PagefindUI({
          element: '#search', showSubResults: false, showImages: false, resetStyles: false,
          processResult: function(result) {
            var parts = [];
            if (result.meta && result.meta.description) parts.push(result.meta.description);
            if (result.meta && result.meta.date) parts.push(result.meta.date);
            var line1 = parts.join(' &middot; ');
            var def = (result.meta && result.meta.definition) ? result.meta.definition : '';
            result.excerpt = (line1 && def) ? line1 + '<br>' + def : (line1 || def || result.excerpt);
            return result;
          }
        });

        // Inject filter pills before the drawer
        var form = searchEl.querySelector('.pagefind-ui__form');
        if (form) {
          var tpl = document.getElementById('searchFiltersTemplate');
          var clone = tpl.content.cloneNode(true);
          var drawer = form.querySelector('.pagefind-ui__drawer');
          if (drawer) form.insertBefore(clone, drawer);
          else form.appendChild(clone);
          filtersEl = form.querySelector('.dd-search-filters');
          countEl = form.querySelector('.dd-search-count');

          if (filtersEl) {
            filtersEl.querySelectorAll('.dd-search-filter-pill').forEach(function(b) {
              b.classList.toggle('active', b.dataset.version === activeFilter);
            });
            filtersEl.addEventListener('click', function(e) {
              var btn = e.target.closest('.dd-search-filter-pill');
              if (!btn) return;
              filtersEl.querySelectorAll('.dd-search-filter-pill').forEach(function(b) { b.classList.remove('active'); });
              btn.classList.add('active');
              activeFilter = btn.dataset.version;
              applyFilter(activeFilter);
              var welcomeText = document.getElementById('ddSearchWelcomeText');
              if (welcomeText) {
                welcomeText.textContent = activeFilter
                  ? 'Search across Data Dictionary ' + activeFilter + ' resources, fields and lookup values.'
                  : 'Search across all Data Dictionary resources, fields and lookup values.';
              }
            });
          }
        }

        // Custom input overlay: user types here, we normalize and proxy to Pagefind
        var pfInput = searchEl.querySelector('.pagefind-ui__search-input');
        if (pfInput) {
          pfInput.style.position = 'absolute';
          pfInput.style.opacity = '0';
          pfInput.style.pointerEvents = 'none';
          var customInput = document.createElement('input');
          customInput.type = 'text';
          customInput.placeholder = 'Search...';
          customInput.className = 'dd-search-input';
          pfInput.parentNode.insertBefore(customInput, pfInput);
          ddCustomInput = customInput;

          function clearSearch() {
            customInput.value = '';
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var emptyEl = document.getElementById('ddSearchEmpty');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.add('visible');
            if (emptyEl) emptyEl.classList.remove('visible');
            if (drawerEl) drawerEl.style.display = 'none';
            if (countEl) countEl.textContent = '';
            pfUI.triggerSearch('');
          }

          var normDebounce = null;
          customInput.addEventListener('input', function() {
            var raw = customInput.value;
            var hasQuery = raw.trim().length > 0;
            if (!hasQuery) { clearSearch(); return; }
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var emptyEl = document.getElementById('ddSearchEmpty');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.remove('visible');
            if (emptyEl) emptyEl.classList.remove('visible');
            if (drawerEl) drawerEl.style.display = '';
            clearTimeout(normDebounce);
            normDebounce = setTimeout(function() {
              var normalized = customInput.value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
              if (normalized) pfUI.triggerSearch(normalized);
            }, 150);
          });

          // Sync Pagefind's Clear button with our custom input
          var clearBtn = searchEl.querySelector('.pagefind-ui__search-clear');
          if (clearBtn) {
            clearBtn.addEventListener('click', function() { clearSearch(); customInput.focus(); });
          }
        }

        // Attach infinite scroll on the drawer
        var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
        if (drawerEl) {
          drawerEl.addEventListener('scroll', function() {
            if (drawerEl.scrollTop + drawerEl.clientHeight >= drawerEl.scrollHeight - 300) {
              var btn = searchEl.querySelector('.pagefind-ui__button');
              if (btn) btn.click();
            }
          });
        }

        // Observe for version badges, result count, and auto-load
        var processing = false;
        observer = new MutationObserver(function() {
          if (processing) return;
          processing = true;
          requestAnimationFrame(function() {
            searchEl.querySelectorAll('.pagefind-ui__result-link:not([data-badge])').forEach(function(link) {
              link.setAttribute('data-badge', '1');
              var url = link.getAttribute('href') || '';
              var m = url.match(/\\/DD(\\d+\\.\\d+)\\//);
              if (m) {
                var badge = document.createElement('span');
                badge.className = 'dd-result-version';
                badge.textContent = 'DD ' + m[1];
                link.appendChild(badge);
              }
            });
            // Exact-name matches go first, in a fixed order (search-ranking.mjs)
            var query = ddCustomInput ? ddCustomInput.value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() : '';
            var resultsList = searchEl.querySelector('.pagefind-ui__results');
            if (query && resultsList) {
              var items = Array.from(resultsList.querySelectorAll('.pagefind-ui__result'));
              var hrefs = items.map(function(item) {
                var link = item.querySelector('.pagefind-ui__result-link');
                return link ? link.getAttribute('href') || '' : '';
              });
              var order = orderSearchResults(hrefs, query, SEARCH_ORDER_OPTIONS);
              if (order.some(function(index, position) { return index !== position; })) {
                observer.disconnect();
                order.forEach(function(index) { resultsList.appendChild(items[index]); });
                observer.observe(searchEl, { childList: true, subtree: true });
              }
            }
            var hasQuery = ddCustomInput && ddCustomInput.value.trim().length > 0;
            var msg = searchEl.querySelector('.pagefind-ui__message');
            var emptyEl = document.getElementById('ddSearchEmpty');
            if (msg && countEl) {
              if (!hasQuery) {
                countEl.textContent = '';
                if (emptyEl) emptyEl.classList.remove('visible');
              } else {
                var txt = msg.textContent || '';
                var cm = txt.match(/(\\d+)\\s+result/);
                var count = cm ? parseInt(cm[1], 10) : -1;
                var newCount = count > 0 ? count + ' results' : '';
                if (countEl.textContent !== newCount) countEl.textContent = newCount;
                if (emptyEl) emptyEl.classList.toggle('visible', count === 0);
              }
            }
            var dEl = searchEl.querySelector('.pagefind-ui__drawer');
            var loadBtn = searchEl.querySelector('.pagefind-ui__button');
            if (dEl && loadBtn && dEl.scrollHeight <= dEl.clientHeight) {
              setTimeout(function() { loadBtn.click(); }, 50);
            }
            processing = false;
          });
        });
        observer.observe(searchEl, { childList: true, subtree: true });

        // Apply initial filter and set welcome text
        if (activeFilter) {
          pfUI.triggerFilters({ 'dd-version': [activeFilter] });
          var welcomeText = document.getElementById('ddSearchWelcomeText');
          if (welcomeText) {
            welcomeText.textContent = 'Search across Data Dictionary ' + activeFilter + ' resources, fields and lookup values.';
          }
        }
      }

      function applyFilter(version) {
        if (!pfUI) return;
        if (version) {
          pfUI.triggerFilters({ 'dd-version': [version] });
        } else {
          pfUI.triggerFilters({});
        }
        // Re-trigger current search term (normalized) so results update
        var raw = ddCustomInput ? ddCustomInput.value : '';
        if (raw) {
          pfUI.triggerSearch(raw.replace(/[^a-zA-Z0-9]/g, '').toLowerCase());
        }
      }

      // Load Pagefind
      var s = document.createElement('script');
      s.src = '/pagefind/pagefind-ui.js';
      s.onload = function() { if (typeof PagefindUI !== 'undefined') initPagefind(); };
      document.head.appendChild(s);

      // Header hamburger
      document.getElementById('menuToggle').addEventListener('click', function() {
        document.getElementById('headerNav').classList.toggle('open');
      });

      // Search modal
      var overlay = document.getElementById('searchOverlay');
      function openSearch() {
        overlay.classList.add('active');
        document.body.classList.add('search-open');
        setTimeout(function() {
          if (ddCustomInput) {
            ddCustomInput.focus();
            var hasQuery = ddCustomInput.value.trim().length > 0;
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.toggle('visible', !hasQuery);
            if (drawerEl) drawerEl.style.display = hasQuery ? '' : 'none';
            if (!hasQuery && countEl) countEl.textContent = '';
          }
        }, 100);
      }
      function closeSearch() {
        overlay.classList.remove('active');
        document.body.classList.remove('search-open');
      }
      // Sidebar accordion — one open at a time
      document.querySelectorAll('.dd-sidebar-section-title').forEach(function(title) {
        title.addEventListener('click', function() {
          var section = title.parentElement;
          var wasExpanded = section.classList.contains('expanded');
          document.querySelectorAll('.dd-sidebar-section').forEach(function(s) {
            s.classList.remove('expanded');
          });
          if (!wasExpanded) section.classList.add('expanded');
        });
      });

      // Center a link in the sidebar by scrolling the sidebar alone.
      // scrollIntoView scrolls every scrollable ancestor, so for a link
      // near the end of the list (which the sidebar cannot center) it
      // scrolled the page as well and the content landed offset.
      function centerInSidebar(link, behavior) {
        var sidebar = document.getElementById('ddSidebar');
        if (!sidebar) return;
        var linkRect = link.getBoundingClientRect();
        var sidebarRect = sidebar.getBoundingClientRect();
        var offset = (linkRect.top - sidebarRect.top) - (sidebar.clientHeight - linkRect.height) / 2;
        sidebar.scrollTo({ top: sidebar.scrollTop + offset, behavior: behavior });
      }

      // Scroll the active sidebar item into view so the selected
      // resource/lookup stays visible instead of jumping to top (#4).
      // Only on desktop — mobile sidebar is a slide-over, not visible on load.
      if (window.innerWidth >= 768) {
        var activeLink = document.querySelector('.dd-nav-resource-link.active');
        if (activeLink) centerInSidebar(activeLink, 'instant');
      }

      var sidebarSearchEl = document.getElementById('sidebarSearch');
      if (sidebarSearchEl) sidebarSearchEl.addEventListener('click', openSearch);
      overlay.addEventListener('click', function(e) { if (e.target === overlay) closeSearch(); });
      document.addEventListener('keydown', function(e) {
        if (e.key === '/' && !e.ctrlKey && !e.metaKey && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
          e.preventDefault();
          openSearch();
        }
        if (e.key === 'Escape') closeSearch();
      });

      // Sidebar toggle (mobile)
      var sidebar = document.getElementById('ddSidebar');
      var sidebarOverlay = document.getElementById('ddSidebarOverlay');
      function toggleSidebar() { sidebar.classList.toggle('open'); sidebarOverlay.classList.toggle('active'); }
      document.getElementById('ddSidebarToggle').addEventListener('click', toggleSidebar);
      sidebarOverlay.addEventListener('click', toggleSidebar);

      // Expand active resource in sidebar
      document.querySelectorAll('.dd-nav-resource-link.active').forEach(function(link) {
        link.closest('.dd-nav-resource').classList.add('expanded');
      });

      // Toggle resource groups
      document.querySelectorAll('.dd-nav-resource-link').forEach(function(link) {
        link.addEventListener('click', function(e) {
          var li = link.closest('.dd-nav-resource');
          if (li.querySelector('.dd-nav-groups')) {
            li.classList.toggle('expanded');
          }
        });
      });

      // Toggle subgroup visibility in sidebar
      document.querySelectorAll('.dd-nav-group.has-children > .dd-nav-group-link').forEach(function(link) {
        link.addEventListener('click', function(e) {
          var li = link.closest('.dd-nav-group');
          if (li.classList.contains('expanded')) {
            e.preventDefault();
            li.classList.remove('expanded');
          } else {
            li.classList.add('expanded');
          }
        });
      });

      // Theme toggle
      document.getElementById('themeToggle').addEventListener('click', function() {
        var isDark = document.documentElement.classList.toggle('dark');
        localStorage.setItem('dd-theme', isDark ? 'dark' : 'light');
      });

      // Copy-to-clipboard buttons
      document.querySelectorAll('.dd-copy-btn').forEach(function(btn) {
        btn.addEventListener('click', function(e) {
          e.preventDefault();
          var text = btn.getAttribute('data-copy');
          if (!text) return;
          navigator.clipboard.writeText(text).then(function() {
            var svg = btn.querySelector('svg');
            var origHTML = svg.outerHTML;
            var w = svg.getAttribute('width') || '18';
            var h = svg.getAttribute('height') || '18';
            svg.outerHTML = '<svg viewBox="0 0 24 24" width="' + w + '" height="' + h + '" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>';
            btn.classList.add('copied');
            setTimeout(function() {
              btn.innerHTML = origHTML;
              btn.classList.remove('copied');
            }, 1500);
          });
        });
      });

      // Table filter — filters rows by text content
      document.querySelectorAll('.dd-table-filter input').forEach(function(input) {
        var wrapper = input.closest('.dd-resource-sticky') || input.parentElement;
        var tableWrapper = wrapper.nextElementSibling;
        // Skip the sticky column headers div (contains a header-only table)
        while (tableWrapper && (tableWrapper.classList.contains('dd-sticky-col-headers') || !tableWrapper.querySelector('table'))) {
          tableWrapper = tableWrapper.nextElementSibling;
        }
        if (!tableWrapper) return;
        var countEl = input.parentElement.querySelector('.dd-table-filter-count');
        var rows = Array.from(tableWrapper.querySelectorAll('table tbody tr'));
        var totalCount = rows.length;

        function applyFilter(query) {
          var allRows = Array.from(tableWrapper.querySelectorAll('table tbody tr'));
          var visible = 0;
          allRows.forEach(function(row) {
            var text = row.textContent.toLowerCase();
            var show = !query || text.indexOf(query) !== -1;
            row.style.display = show ? '' : 'none';
            if (show) visible++;
          });
          // Hide group headings + their tables when no rows match
          var headings = Array.from(tableWrapper.querySelectorAll('.dd-group-heading'));
          headings.forEach(function(h) {
            var table = h.nextElementSibling;
            while (table && table.tagName !== 'TABLE') table = table.nextElementSibling;
            if (!table) return;
            var visibleRows = Array.from(table.querySelectorAll('tbody tr')).filter(function(r) { return r.style.display !== 'none'; });
            var empty = visibleRows.length === 0 && !!query;
            h.style.display = empty ? 'none' : '';
            table.style.display = empty ? 'none' : '';
          });
          // Repaint zebra stripes on visible rows only
          var visibleIdx = 0;
          allRows.forEach(function(row) {
            if (row.style.display !== 'none') {
              row.style.background = (visibleIdx % 2 === 1) ? 'rgba(0, 0, 0, 0.04)' : '';
              visibleIdx++;
            } else {
              row.style.background = '';
            }
          });
          if (countEl) {
            countEl.textContent = query ? visible + ' of ' + allRows.length : '';
          }
        }
        // Expose applyFilter so the group toggle can re-apply after restoring HTML
        tableWrapper._applyFilter = applyFilter;
        input.addEventListener('input', function() {
          applyFilter(input.value.toLowerCase().trim());
        });
      });

      // Collapsible panels
      document.querySelectorAll('.dd-collapsible-toggle').forEach(function(btn) {
        btn.addEventListener('click', function() {
          btn.parentElement.classList.toggle('open');
        });
      });

      // Definition callout toggle — only show button when text is actually clamped
      document.querySelectorAll('.dd-definition-callout').forEach(function(callout) {
        var textEl = callout.querySelector('.dd-callout-text');
        var btn = callout.querySelector('.dd-callout-toggle');
        if (!textEl || !btn) return;
        function checkOverflow() {
          if (window.innerWidth > 768) { callout.classList.remove('needs-toggle'); return; }
          callout.classList.remove('expanded');
          btn.textContent = '... more';
          var isOverflowing = textEl.scrollHeight > textEl.clientHeight + 1;
          callout.classList.toggle('needs-toggle', isOverflowing);
        }
        btn.addEventListener('click', function() {
          var expanded = callout.classList.toggle('expanded');
          btn.textContent = expanded ? 'less' : '... more';
        });
        checkOverflow();
        window.addEventListener('resize', checkOverflow);
      });

      // Notes and Guidance — a note past ${NOTES_AND_GUIDANCE_CLAMP_LINES} lines shows its first lines and a toggle. The clamp is
      // added only after measuring, so a page whose script does not run shows every note in full.
      document.querySelectorAll('.dd-notes-callout').forEach(function(callout) {
        var body = callout.querySelector('.dd-notes-body');
        var btn = callout.querySelector('.dd-notes-toggle');
        if (!body || !btn) return;
        function checkLength() {
          var wasClamped = callout.classList.contains('needs-toggle');
          callout.classList.remove('needs-toggle');
          var limit = parseFloat(getComputedStyle(body).lineHeight) * ${NOTES_AND_GUIDANCE_CLAMP_LINES};
          var isLong = body.scrollHeight > limit + 1;
          callout.classList.toggle('needs-toggle', isLong);
          if (!isLong || !wasClamped) {
            callout.classList.remove('expanded');
            btn.setAttribute('aria-expanded', 'false');
            btn.textContent = '${NOTES_AND_GUIDANCE_SHOW_MORE}';
          }
        }
        btn.addEventListener('click', function() {
          var expanded = callout.classList.toggle('expanded');
          btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
          btn.textContent = expanded ? '${NOTES_AND_GUIDANCE_SHOW_LESS}' : '${NOTES_AND_GUIDANCE_SHOW_MORE}';
        });
        checkLength();
        window.addEventListener('resize', checkLength);
      });

      // Pill-based sort helper — returns a reset function
      function initSortPills(container, onSort) {
        if (!container) return function() {};
        var pills = Array.from(container.querySelectorAll('.dd-sort-pill'));
        var currentField = pills.length ? pills[0].dataset.sort : '';
        var ascending = true;
        pills.forEach(function(pill) {
          pill.addEventListener('click', function() {
            var sf = pill.dataset.sort;
            if (sf === currentField) {
              ascending = !ascending;
            } else {
              currentField = sf;
              ascending = true;
              pills.forEach(function(p) { p.classList.remove('active'); });
              pill.classList.add('active');
            }
            var arrow = pill.querySelector('.dd-sort-arrow');
            pills.forEach(function(p) {
              var a = p.querySelector('.dd-sort-arrow');
              if (a) a.innerHTML = '&#9650;';
            });
            if (arrow) arrow.innerHTML = ascending ? '&#9650;' : '&#9660;';
            onSort(currentField, ascending);
          });
        });
        return function resetPills() {
          currentField = pills.length ? pills[0].dataset.sort : '';
          ascending = true;
          pills.forEach(function(p) {
            p.classList.remove('active');
            var a = p.querySelector('.dd-sort-arrow');
            if (a) a.innerHTML = '&#9650;';
          });
          if (pills.length) pills[0].classList.add('active');
        };
      }

      // Sort + filter controls for version landing (resource grid)
      var resGrid = document.getElementById('ddResourceGrid');
      if (resGrid) {
        var resToolbar = resGrid.previousElementSibling;
        initSortPills(resToolbar, function(field, asc) {
          var cards = Array.from(resGrid.querySelectorAll('.dd-resource-card'));
          cards.sort(function(a, b) {
            if (field === 'name') {
              return asc ? a.dataset.name.localeCompare(b.dataset.name) : b.dataset.name.localeCompare(a.dataset.name);
            } else if (field === 'fields') {
              var fa = parseInt(a.dataset.fields), fb = parseInt(b.dataset.fields);
              return asc ? fb - fa : fa - fb;
            }
            return 0;
          });
          cards.forEach(function(c) { resGrid.appendChild(c); });
        });
        var resFilterInput = resToolbar.querySelector('.dd-table-filter input');
        var resFilterCount = resToolbar.querySelector('.dd-table-filter-count');
        if (resFilterInput) {
          var allCards = Array.from(resGrid.querySelectorAll('.dd-resource-card'));
          resFilterInput.addEventListener('input', function() {
            var q = resFilterInput.value.toLowerCase().trim();
            var visible = 0;
            allCards.forEach(function(card) {
              var name = (card.dataset.name || '').toLowerCase();
              var desc = (card.querySelector('.dd-resource-desc') || {}).textContent || '';
              var match = !q || name.indexOf(q) !== -1 || desc.toLowerCase().indexOf(q) !== -1;
              card.style.display = match ? '' : 'none';
              if (match) visible++;
            });
            resFilterCount.textContent = q ? visible + ' of ' + allCards.length : '';
          });
        }
      }

      // Sort controls for resource pages
      var wrapper = document.querySelector('.dd-fields-table-wrapper');
      if (wrapper) {
        var groupToggle = document.getElementById('ddGroupToggle');
        var originalHTML = wrapper.innerHTML;
        var groupsVisible = !!groupToggle;

        // Calculate sticky offset from resource sticky header
        var stickyColHeaders = document.querySelector('.dd-sticky-col-headers');
        function updateStickyOffset() {
          var stickyHeader = document.querySelector('.dd-resource-sticky');
          if (stickyHeader) {
            // After collapse, offsetHeight may not reflect the final
            // animated size. Use scrollHeight when collapsed to get
            // the true rendered height post-transition.
            var height = stickyHeader.offsetHeight;
            var top = height + 64;
            if (stickyColHeaders) stickyColHeaders.style.setProperty('--sticky-thead-top', top + 'px');
            wrapper.style.setProperty('--sticky-thead-top', top + 'px');
          }
        }
        updateStickyOffset();
        window.addEventListener('resize', updateStickyOffset);

        function flatSort(field, ascending) {
          var headings = wrapper.querySelectorAll('.dd-group-heading');
          var tables = wrapper.querySelectorAll('.dd-fields-table');
          headings.forEach(function(h) { h.style.display = 'none'; });
          var allRows = [];
          tables.forEach(function(t) {
            Array.from(t.querySelectorAll('tbody tr')).forEach(function(r) { allRows.push(r); });
          });
          allRows.sort(function(a, b) {
            var va, vb;
            if (field === 'name') {
              va = a.dataset.name || ''; vb = b.dataset.name || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'usage') {
              va = parseFloat(a.dataset.usage) || -1; vb = parseFloat(b.dataset.usage) || -1;
              return ascending ? vb - va : va - vb;
            } else if (field === 'added') {
              va = a.dataset.added || ''; vb = b.dataset.added || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'type') {
              va = a.dataset.type || ''; vb = b.dataset.type || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'revised') {
              va = a.dataset.revised || ''; vb = b.dataset.revised || '';
              return ascending ? vb.localeCompare(va) : va.localeCompare(vb);
            }
            return 0;
          });
          if (tables.length > 0) {
            var mainTbody = tables[0].querySelector('tbody');
            allRows.forEach(function(r) { mainTbody.appendChild(r); });
            for (var i = 1; i < tables.length; i++) tables[i].style.display = 'none';
          }
          wrapper.classList.remove('dd-grouped');
        }

        // Sidebar group tree for the active resource
        var sidebarGroups = document.querySelector('.dd-nav-resource.expanded > .dd-nav-groups');

        var fieldSortContainer = document.querySelector('.dd-sort-controls');
        var mobileSortAscending = true;
        var mobileSortSelect = fieldSortContainer ? fieldSortContainer.querySelector('.dd-sort-select') : null;
        var mobileSortDirBtn = fieldSortContainer ? fieldSortContainer.querySelector('.dd-sort-dir-btn') : null;

        function reapplyFilter() {
          var filterInput = document.querySelector('.dd-table-filter input');
          if (filterInput && filterInput.value.trim()) {
            filterInput.dispatchEvent(new Event('input'));
          }
        }

        function doSort(field, ascending) {
          if (groupToggle && groupsVisible) {
            groupsVisible = false;
            groupToggle.classList.remove('active');
          }
          flatSort(field, ascending);
          reapplyFilter();
          updateStickyOffset();
          if (sidebarGroups) sidebarGroups.style.display = 'none';
        }

        var resetPills = initSortPills(fieldSortContainer, function(field, ascending) {
          doSort(field, ascending);
          // Sync mobile select
          if (mobileSortSelect) mobileSortSelect.value = field;
          mobileSortAscending = ascending;
          if (mobileSortDirBtn) mobileSortDirBtn.innerHTML = ascending ? '&#9650;' : '&#9660;';
        });

        // Mobile sort dropdown
        if (mobileSortSelect) {
          mobileSortSelect.addEventListener('change', function() {
            mobileSortAscending = true;
            if (mobileSortDirBtn) mobileSortDirBtn.innerHTML = '&#9650;';
            doSort(mobileSortSelect.value, true);
            // Sync desktop pills
            var pills = fieldSortContainer.querySelectorAll('.dd-sort-pill');
            pills.forEach(function(p) { p.classList.remove('active'); var a = p.querySelector('.dd-sort-arrow'); if (a) a.innerHTML = '&#9650;'; });
            var matchPill = fieldSortContainer.querySelector('.dd-sort-pill[data-sort="' + mobileSortSelect.value + '"]');
            if (matchPill) matchPill.classList.add('active');
          });
        }
        if (mobileSortDirBtn) {
          mobileSortDirBtn.addEventListener('click', function() {
            mobileSortAscending = !mobileSortAscending;
            mobileSortDirBtn.innerHTML = mobileSortAscending ? '&#9650;' : '&#9660;';
            doSort(mobileSortSelect ? mobileSortSelect.value : 'name', mobileSortAscending);
          });
        }

        function resetMobileSort() {
          mobileSortAscending = true;
          if (mobileSortSelect) mobileSortSelect.value = 'name';
          if (mobileSortDirBtn) mobileSortDirBtn.innerHTML = '&#9650;';
        }

        if (groupToggle) {
          groupToggle.addEventListener('click', function() {
            if (groupsVisible) {
              groupsVisible = false;
              groupToggle.classList.remove('active');
              flatSort('name', true);
              reapplyFilter();
              resetPills();
              resetMobileSort();
              updateStickyOffset();
              if (sidebarGroups) sidebarGroups.style.display = 'none';
            } else {
              groupsVisible = true;
              groupToggle.classList.add('active');
              wrapper.classList.add('dd-grouped');
              wrapper.innerHTML = originalHTML;
              resetPills();
              resetMobileSort();
              updateStickyOffset();
              initScrollSpy();
              if (sidebarGroups) sidebarGroups.style.display = '';
              // Re-apply active filter after restoring groups
              var filterInput = document.querySelector('.dd-table-filter input');
              if (filterInput && filterInput.value.trim()) {
                filterInput.dispatchEvent(new Event('input'));
              }
            }
          });
        }
      }

      // Sort controls for xref/browse-by value pages
      var xrefSortContainer = document.querySelector('.dd-xref-sort');
      var xrefTable = document.querySelector('.dd-xref-table');
      if (xrefSortContainer && xrefTable) {
        var xrefMobileSortAsc = true;
        var xrefMobileSelect = xrefSortContainer.querySelector('.dd-sort-select');
        var xrefMobileDirBtn = xrefSortContainer.querySelector('.dd-sort-dir-btn');

        function xrefSort(field, ascending) {
          var tbody = xrefTable.querySelector('tbody');
          var rows = Array.from(tbody.querySelectorAll('tr'));
          rows.sort(function(a, b) {
            var va, vb;
            if (field === 'name') {
              va = a.dataset.name || ''; vb = b.dataset.name || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'resource') {
              va = a.dataset.resource || ''; vb = b.dataset.resource || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'type') {
              va = a.dataset.type || ''; vb = b.dataset.type || '';
              return ascending ? va.localeCompare(vb) : vb.localeCompare(va);
            } else if (field === 'usage') {
              va = parseFloat(a.dataset.usage) || -1; vb = parseFloat(b.dataset.usage) || -1;
              return ascending ? vb - va : va - vb;
            }
            return 0;
          });
          rows.forEach(function(r) { tbody.appendChild(r); });
        }

        initSortPills(xrefSortContainer, function(field, ascending) {
          xrefSort(field, ascending);
          if (xrefMobileSelect) xrefMobileSelect.value = field;
          xrefMobileSortAsc = ascending;
          if (xrefMobileDirBtn) xrefMobileDirBtn.innerHTML = ascending ? '&#9650;' : '&#9660;';
        });

        if (xrefMobileSelect) {
          xrefMobileSelect.addEventListener('change', function() {
            xrefMobileSortAsc = true;
            if (xrefMobileDirBtn) xrefMobileDirBtn.innerHTML = '&#9650;';
            xrefSort(xrefMobileSelect.value, true);
          });
        }
        if (xrefMobileDirBtn) {
          xrefMobileDirBtn.addEventListener('click', function() {
            xrefMobileSortAsc = !xrefMobileSortAsc;
            xrefMobileDirBtn.innerHTML = xrefMobileSortAsc ? '&#9650;' : '&#9660;';
            var field = xrefMobileSelect ? xrefMobileSelect.value : 'name';
            xrefSort(field, xrefMobileSortAsc);
          });
        }

        // Set sticky offset for xref column headers
        var xrefColHeaders = document.querySelector('.dd-xref-col-headers');
        if (xrefColHeaders) {
          var xrefSticky = document.querySelector('.dd-resource-sticky');
          if (xrefSticky) {
            var xrefTop = xrefSticky.offsetHeight + 64;
            xrefColHeaders.style.setProperty('--sticky-thead-top', xrefTop + 'px');
          }
          window.addEventListener('resize', function() {
            if (xrefSticky) {
              xrefColHeaders.style.setProperty('--sticky-thead-top', (xrefSticky.offsetHeight + 64) + 'px');
            }
          });
        }
      }

      // Progressive collapse: only on resource/lookup/xref field pages (not version landing).
      // Uses a fixed threshold (initial header height captured once) to avoid flickering
      // from the header height changing when collapsed.
      if (window.innerWidth < 768 && !document.getElementById('ddResourceGrid')) {
        var resourceSticky = document.querySelector('.dd-resource-sticky');
        if (resourceSticky) {
          var collapseThreshold = resourceSticky.offsetHeight;
          var isCollapsed = false;
          var onScroll = function() {
            var scrollY = window.scrollY || window.pageYOffset || 0;
            // Collapse when scrolled past the initial header. Uncollapse
            // only when scrolled back near the very top (hysteresis).
            if (!isCollapsed && scrollY > collapseThreshold) {
              isCollapsed = true;
              resourceSticky.classList.add('scrolled');
              updateStickyOffset();
            } else if (isCollapsed && scrollY < 20) {
              isCollapsed = false;
              resourceSticky.classList.remove('scrolled');
              updateStickyOffset();
            }
          };
          window.addEventListener('scroll', onScroll, { passive: true });
        }
      }

      // Scroll-spy: sync sidebar tree with visible group headings
      var groupLinks = document.querySelectorAll('.dd-nav-group-link');
      var activeGroupLink = null;
      var currentObserver = null;

      function initScrollSpy() {
        var groupHeadings = document.querySelectorAll('.dd-group-heading');
        if (groupHeadings.length === 0) return;
        var mobileGroupLabel = document.getElementById('ddMobileGroupLabel');

        if (currentObserver) currentObserver.disconnect();

        currentObserver = new IntersectionObserver(function(entries) {
          var topEntry = null;
          entries.forEach(function(entry) {
            if (entry.isIntersecting) {
              if (!topEntry || entry.boundingClientRect.top < topEntry.boundingClientRect.top) {
                topEntry = entry;
              }
            }
          });
          if (topEntry) activateGroupLink(topEntry.target.id, mobileGroupLabel);
        }, { rootMargin: '-80px 0px -60% 0px' });

        groupHeadings.forEach(function(h) { currentObserver.observe(h); });
      }

      function activateGroupLink(id, mobileGroupLabel) {
        if (activeGroupLink) activeGroupLink.classList.remove('active');
        var link = null;
        for (var i = 0; i < groupLinks.length; i++) {
          if (groupLinks[i].getAttribute('href') === '#' + id) {
            link = groupLinks[i];
            break;
          }
        }
        if (!link) return;
        activeGroupLink = link;
        link.classList.add('active');
        // Update mobile group indicator
        if (mobileGroupLabel) {
          mobileGroupLabel.textContent = link.textContent.trim();
        }
        // Expand this group and all ancestor group nodes
        var group = link.closest('.dd-nav-group');
        while (group) {
          group.classList.add('expanded');
          group = group.parentElement.closest('.dd-nav-group');
        }
        // Scroll sidebar to keep active link visible
        var sidebar = document.getElementById('ddSidebar');
        if (sidebar && link.offsetParent) {
          var linkRect = link.getBoundingClientRect();
          var sidebarRect = sidebar.getBoundingClientRect();
          if (linkRect.top < sidebarRect.top || linkRect.bottom > sidebarRect.bottom) {
            centerInSidebar(link, 'smooth');
          }
        }
      }

      initScrollSpy();
    });`;
}

function getLandingCSS() {
  return `    :root {
      --reso-navy: #1a2f58;
      --reso-navy-dark: #0f1d38;
      --reso-navy-light: #2a4a7f;
      --reso-orange: #ff9900;
      --reso-orange-light: #fff3e0;
      --reso-green: #38a169;
      --reso-green-light: #e6f7ed;
      --reso-blue: #007e9e;
      --reso-blue-light: #e0f4f8;
      --reso-gray-50: #f7fafc;
      --reso-gray-100: #edf2f7;
      --reso-gray-200: #e2e8f0;
      --reso-gray-300: #cbd5e0;
      --reso-gray-500: #718096;
      --reso-gray-600: #4a5568;
      --reso-gray-700: #2d3748;
      --reso-gray-800: #1a202c;
      --reso-gray-900: #171923;
    }

    html.dark {
      --reso-gray-50: #1a202c;
      --reso-gray-100: #2d3748;
      --reso-gray-200: #4a5568;
      --reso-gray-300: #718096;
      --reso-gray-500: #a0aec0;
      --reso-gray-600: #cbd5e0;
      --reso-gray-700: #e2e8f0;
      --reso-gray-800: #edf2f7;
      --reso-gray-900: #f7fafc;
      --reso-green-light: rgba(56,161,105,0.15);
      --reso-orange-light: rgba(255,153,0,0.15);
      --reso-blue-light: rgba(0,126,158,0.15);
    }
    html.dark .dd-landing-tile,
    html.dark .dd-landing-related-grid,
    html.dark .dd-landing-note,
    html.dark .search-modal { background: var(--reso-gray-100); }

    * { margin: 0; padding: 0; box-sizing: border-box; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: var(--reso-gray-50);
      color: var(--reso-gray-700);
      line-height: 1.6;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    /* Header */
    .site-header {
      background: var(--reso-navy);
      padding: 0 1.5rem;
      height: 64px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      position: sticky;
      top: 0;
      z-index: 50;
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
    }
    .site-header a { color: white; text-decoration: none; }
    .header-logo {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      font-size: 1.25rem;
      font-weight: 700;
      letter-spacing: -0.025em;
    }
    .header-logo img { height: 36px; width: auto; }
    .header-nav { display: flex; gap: 1.5rem; align-items: center; }
    .header-nav a {
      font-size: 0.875rem;
      font-weight: 500;
      opacity: 0.85;
      transition: opacity 0.15s;
    }
    .header-nav a:hover { opacity: 1; color: var(--reso-orange); }

    .menu-toggle {
      display: none;
      background: none;
      border: none;
      cursor: pointer;
      padding: 0.5rem;
      color: white;
    }
    .menu-toggle svg { width: 24px; height: 24px; fill: currentColor; }

    @media (max-width: 768px) {
      .site-header { flex-wrap: wrap; height: auto; min-height: 64px; }
      .menu-toggle { display: block; order: 3; }
      .theme-toggle { margin-top: 0.5rem; justify-content: center; }
      .header-nav {
        display: none;
        flex-direction: column;
        width: 100%;
        gap: 0;
        padding: 0.5rem 0 1rem;
        border-top: 1px solid rgba(255,255,255,0.15);
        order: 4;
      }
      .header-nav.open { display: flex; }
      .header-nav a {
        padding: 0.625rem 0;
        opacity: 1;
        border-bottom: 1px solid rgba(255,255,255,0.08);
      }
      .header-nav a:last-of-type { border-bottom: none; }
    }

    /* Footer */
    .site-footer {
      background: var(--reso-navy);
      color: rgba(255,255,255,0.6);
      text-align: center;
      padding: 1.5rem;
      font-size: 0.8125rem;
    }
    .site-footer a { color: rgba(255,255,255,0.8); text-decoration: none; }
    .site-footer a:hover { color: var(--reso-orange); }

    /* Landing page */
    .dd-landing {
      flex: 1;
      max-width: 1100px;
      width: 100%;
      margin: 0 auto;
      padding: 1.75rem 1.5rem;
    }

    .dd-landing-header {
      margin-bottom: 1.5rem;
    }
    .dd-landing-header h1 {
      font-size: 1.75rem;
      font-weight: 700;
      color: var(--reso-gray-800);
      letter-spacing: -0.025em;
    }
    .dd-landing-header p {
      font-size: 0.95rem;
      color: var(--reso-gray-500);
      margin-top: 0.375rem;
      max-width: 700px;
      line-height: 1.6;
    }

    .dd-hero-search {
      margin-top: 1.25rem;
      max-width: 520px;
      position: relative;
      cursor: pointer;
    }
    .dd-hero-search-input {
      width: 100%;
      padding: 0.75rem 1rem 0.75rem 2.75rem;
      font-size: 0.9375rem;
      border: 1.5px solid var(--reso-gray-300);
      border-radius: 0.5rem;
      background: white;
      color: var(--reso-gray-600);
      cursor: pointer;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .dd-hero-search-input:hover {
      border-color: var(--reso-blue);
      box-shadow: 0 2px 8px rgba(0,0,0,0.06);
    }
    html.dark .dd-hero-search-input { background: var(--reso-gray-100); }
    .dd-hero-search-icon {
      position: absolute;
      left: 0.875rem;
      top: 50%;
      transform: translateY(-50%);
      width: 18px;
      height: 18px;
      fill: none;
      stroke: var(--reso-gray-500);
      stroke-width: 2;
      stroke-linecap: round;
      stroke-linejoin: round;
      pointer-events: none;
    }
    .dd-hero-search-kbd {
      position: absolute;
      right: 0.75rem;
      top: 50%;
      transform: translateY(-50%);
      font-size: 0.6875rem;
      font-family: inherit;
      color: var(--reso-gray-500);
      background: var(--reso-gray-100);
      border: 1px solid var(--reso-gray-300);
      border-radius: 0.25rem;
      padding: 0.125rem 0.5rem;
      pointer-events: none;
    }

    .dd-landing-note {
      margin-top: 2rem;
      padding: 0.75rem 1rem;
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-left: 3px solid var(--reso-blue);
      border-radius: 0.375rem;
      font-size: 0.8125rem;
      color: var(--reso-gray-600);
      line-height: 1.6;
      max-width: 600px;
    }
    .dd-landing-note a {
      color: var(--reso-blue);
      text-decoration: none;
      font-weight: 500;
    }
    .dd-landing-note a:hover { text-decoration: underline; }

    .dd-landing-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 1rem;
    }
    @media (min-width: 640px) {
      .dd-landing-grid { grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
    }

    .dd-landing-tile-wrap {
      position: relative;
    }
    .dd-landing-tile {
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.625rem;
      padding: 1.5rem;
      text-decoration: none;
      color: inherit;
      transition: box-shadow 0.15s, border-color 0.15s;
      display: block;
    }
    .dd-landing-tile:hover {
      box-shadow: 0 4px 16px rgba(0,0,0,0.08);
      border-color: var(--reso-blue);
    }
    .dd-landing-tile-legacy {
      opacity: 0.75;
    }
    .dd-landing-tile-legacy:hover {
      opacity: 1;
    }
    /* Download-spec icon: sibling of the tile, absolutely positioned in
       the bottom-right corner so it doesn't collide with the status
       badge in the top-right (LEGACY / ACTIVE / DRAFT). Sits above the
       tile click target so clicks on the icon go to the XLSX, not the
       version landing page. */
    .dd-landing-tile-download {
      position: absolute;
      bottom: 0.75rem;
      right: 0.75rem;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 1.75rem;
      height: 1.75rem;
      border-radius: 0.375rem;
      color: var(--reso-gray-400);
      background: transparent;
      transition: background 0.15s, color 0.15s;
      z-index: 1;
    }
    .dd-landing-tile-download:hover {
      background: var(--reso-gray-100);
      color: var(--reso-blue);
    }
    html.dark .dd-landing-tile-download { color: var(--reso-gray-400); }
    html.dark .dd-landing-tile-download:hover { background: var(--reso-gray-100); color: var(--reso-blue); }

    .dd-landing-tile-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 0.375rem;
    }
    .dd-landing-tile-header h2 {
      font-size: 1.25rem;
      font-weight: 700;
      color: var(--reso-gray-800);
    }

    .dd-landing-badge {
      display: inline-flex;
      align-items: center;
      padding: 0.1875rem 0.625rem;
      border-radius: 0.25rem;
      font-size: 0.6875rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .dd-landing-badge-active {
      background: var(--reso-green-light);
      color: var(--reso-green);
    }
    .dd-landing-badge-legacy {
      background: var(--reso-gray-100);
      color: var(--reso-gray-500);
    }
    .dd-landing-badge-draft {
      background: var(--reso-orange-light);
      color: var(--reso-orange);
    }

    .dd-landing-tile-approved {
      font-size: 0.8125rem;
      color: var(--reso-gray-500);
      margin-bottom: 1rem;
    }

    .dd-landing-tile-stats {
      display: flex;
      gap: 1.5rem;
    }
    .dd-landing-stat {
      display: flex;
      flex-direction: column;
    }
    .dd-landing-stat-number {
      font-size: 1.25rem;
      font-weight: 700;
      color: var(--reso-gray-800);
      line-height: 1.2;
    }
    .dd-landing-stat-label {
      font-size: 0.6875rem;
      color: var(--reso-gray-500);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    /* Related Resources */
    .dd-landing-related {
      margin-top: 2.5rem;
    }
    .dd-landing-related h3 {
      font-size: 0.75rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--reso-gray-500);
      margin-bottom: 0.75rem;
    }
    .dd-landing-related-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 0;
      background: white;
      border: 1px solid var(--reso-gray-200);
      border-radius: 0.625rem;
      overflow: hidden;
    }
    @media (min-width: 768px) {
      .dd-landing-related-grid { grid-template-columns: repeat(2, 1fr); }
    }
    .dd-landing-related-item {
      padding: 1rem 1.25rem;
      border-bottom: 1px solid var(--reso-gray-100);
      display: flex;
      align-items: center;
      gap: 0.75rem;
      text-decoration: none;
      color: inherit;
      transition: background 0.1s;
    }
    .dd-landing-related-item:hover { background: var(--reso-gray-50); }
    .dd-landing-related-item:last-child { border-bottom: none; }
    @media (min-width: 768px) {
      .dd-landing-related-item { border-right: 1px solid var(--reso-gray-100); }
      .dd-landing-related-item:nth-child(2n) { border-right: none; }
      .dd-landing-related-item:nth-last-child(-n+2) { border-bottom: none; }
    }
    .dd-landing-related-icon {
      width: 36px;
      height: 36px;
      border-radius: 0.375rem;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .dd-landing-related-icon svg { width: 18px; height: 18px; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .dd-landing-related-icon-navy { background: rgba(26,47,88,0.1); }
    .dd-landing-related-icon-navy svg { stroke: var(--reso-navy); }
    .dd-landing-related-icon-blue { background: rgba(0,126,158,0.1); }
    .dd-landing-related-icon-blue svg { stroke: var(--reso-blue); }
    .dd-landing-related-icon-orange { background: rgba(255,153,0,0.1); }
    .dd-landing-related-icon-orange svg { stroke: var(--reso-orange); }
    .dd-landing-related-icon-green { background: rgba(56,161,105,0.1); }
    .dd-landing-related-icon-green svg { stroke: var(--reso-green); }
    html.dark .dd-landing-related-icon-navy { background: rgba(99,179,237,0.15); }
    html.dark .dd-landing-related-icon-navy svg { stroke: #63b3ed; }
    html.dark .dd-landing-related-icon-blue { background: rgba(99,179,237,0.15); }
    html.dark .dd-landing-related-icon-blue svg { stroke: #4fd1c5; }
    html.dark .dd-landing-related-icon-orange { background: rgba(255,153,0,0.15); }
    html.dark .dd-landing-related-icon-orange svg { stroke: #fbd38d; }
    html.dark .dd-landing-related-icon-green { background: rgba(72,187,120,0.15); }
    html.dark .dd-landing-related-icon-green svg { stroke: #68d391; }
    .dd-landing-related-text h4 {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--reso-gray-800);
    }
    .dd-landing-related-text p {
      font-size: 0.75rem;
      color: var(--reso-gray-500);
      margin-top: 0.125rem;
    }

    /* Acknowledgements */
    .dd-landing-acknowledgements {
      margin-top: 2.5rem;
      padding-top: 1.5rem;
      border-top: 1px solid var(--reso-gray-200);
    }
    .dd-landing-acknowledgements p {
      font-size: 0.8125rem;
      color: var(--reso-gray-500);
      line-height: 1.6;
    }
    .dd-landing-acknowledgements a {
      color: var(--reso-blue);
      text-decoration: none;
      font-weight: 600;
    }
    .dd-landing-acknowledgements a:hover { text-decoration: underline; }

    /* Theme toggle */
    .theme-toggle {
      background: rgba(255,255,255,0.15);
      border: 1px solid rgba(255,255,255,0.25);
      border-radius: 0.375rem;
      color: rgba(255,255,255,0.7);
      padding: 0.375rem 0.5rem;
      cursor: pointer;
      display: flex;
      align-items: center;
      transition: background 0.15s;
    }
    .theme-toggle:hover { background: rgba(255,255,255,0.25); color: white; }
    .theme-toggle svg { width: 16px; height: 16px; fill: currentColor; }
    .theme-toggle .icon-moon { display: block; }
    .theme-toggle .icon-sun { display: none; }
    html.dark .theme-toggle .icon-moon { display: none; }
    html.dark .theme-toggle .icon-sun { display: block; }

    /* Search trigger */
    .search-trigger {
      background: rgba(255,255,255,0.15);
      border: 1px solid rgba(255,255,255,0.25);
      border-radius: 0.375rem;
      color: rgba(255,255,255,0.7);
      font-size: 0.8125rem;
      padding: 0.375rem 0.75rem;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 0.5rem;
      transition: background 0.15s;
    }
    .search-trigger:hover {
      background: rgba(255,255,255,0.25);
      color: white;
    }
    .search-trigger svg { width: 14px; height: 14px; fill: currentColor; }
    .search-trigger kbd {
      font-family: inherit;
      font-size: 0.6875rem;
      background: rgba(255,255,255,0.15);
      border-radius: 0.25rem;
      padding: 0.125rem 0.375rem;
    }
    @media (max-width: 768px) {
      .search-trigger { margin-top: 0.5rem; justify-content: center; }
      .search-trigger kbd { display: none; }
    }

    /* Search modal — reuses same styles as version pages */
    .search-modal-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.5);
      z-index: 100;
      align-items: flex-start;
      justify-content: center;
      padding-top: 10vh;
    }
    .search-modal-overlay.active { display: flex; }
    body.search-open { overflow: hidden; }
    .search-modal {
      background: white;
      border-radius: 0.75rem;
      width: 90%;
      max-width: 640px;
      height: 70vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
    }
    @media (max-width: 768px) {
      .search-modal-overlay { padding-top: 1rem; }
      .search-modal { width: calc(100% - 1.5rem); height: 85vh; border-radius: 0.5rem; }
    }
    /* Pagefind flexbox layout — input+pills stay fixed, drawer scrolls */
    #search, .pagefind-ui, .pagefind-ui .pagefind-ui__form {
      display: flex !important; flex-direction: column !important; flex: 1 !important; min-height: 0 !important;
    }
    .pagefind-ui .pagefind-ui__form { padding: 1rem 1rem 0 !important; position: relative !important; }
    .pagefind-ui .pagefind-ui__form::before { position: absolute !important; top: 1.875rem !important; left: 1.625rem !important; width: 18px !important; height: 18px !important; }
    html.dark .pagefind-ui .pagefind-ui__form { background: #1e293b; }
    .pagefind-ui .pagefind-ui__search-input {
      border: 1.5px solid var(--reso-gray-300) !important; border-radius: 0.5rem !important;
      padding: 0.625rem 3.5rem 0.625rem 2.5rem !important; font-size: 1rem !important;
      color: var(--reso-gray-800) !important; background: var(--reso-gray-50) !important;
      font-family: inherit !important; height: auto !important;
    }
    .pagefind-ui .pagefind-ui__search-input::placeholder { color: var(--reso-gray-500) !important; }
    .pagefind-ui .pagefind-ui__search-input:focus {
      border-color: var(--reso-blue) !important; box-shadow: 0 0 0 3px rgba(0,126,158,0.15) !important; outline: none !important;
    }
    .dd-search-input {
      width: 100%; border: 1.5px solid var(--reso-gray-300); border-radius: 0.5rem;
      padding: 0.625rem 3.5rem 0.625rem 2.5rem; font-size: 1rem;
      color: var(--reso-gray-800); background: var(--reso-gray-50); font-family: inherit; box-sizing: border-box;
    }
    .dd-search-input::placeholder { color: var(--reso-gray-500); }
    .dd-search-input:focus { border-color: var(--reso-blue); box-shadow: 0 0 0 3px rgba(0,126,158,0.15); outline: none; }
    html.dark .dd-search-input { background: #2d3748; border-color: #4a5568; color: #e2e8f0; }
    html.dark .dd-search-input::placeholder { color: #718096; }
    .pagefind-ui .pagefind-ui__search-clear {
      position: absolute !important; top: 1rem !important; right: 1.5rem !important;
      color: var(--reso-gray-500) !important; font-size: 0.8125rem !important; font-weight: 500 !important;
      background: none !important; border: none !important; padding: 0.125rem 0.375rem !important; cursor: pointer !important;
    }
    .pagefind-ui .pagefind-ui__search-clear:hover { color: var(--reso-gray-800) !important; }
    .dd-search-meta { display: flex; align-items: center; justify-content: space-between; padding: 0.5rem 0 0.75rem; border-bottom: 1px solid var(--reso-gray-200); }
    .dd-search-filters { display: flex; gap: 0.375rem; flex-wrap: wrap; }
    .dd-search-filter-pill { padding: 0.1875rem 0.625rem; border-radius: 0.25rem; border: 1px solid var(--reso-gray-200); background: transparent; color: var(--reso-gray-600); font-size: 0.6875rem; font-weight: 500; cursor: pointer; transition: all 0.1s; }
    .dd-search-filter-pill:hover { border-color: var(--reso-blue); color: var(--reso-blue); }
    .dd-search-filter-pill.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    .dd-search-count { font-size: 0.6875rem; color: var(--reso-gray-500); white-space: nowrap; }
    .pagefind-ui .pagefind-ui__button { height: 0 !important; overflow: hidden !important; opacity: 0 !important; padding: 0 !important; margin: 0 !important; border: none !important; }
    .pagefind-ui .pagefind-ui__message { position: absolute !important; width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; }
    .pagefind-ui .pagefind-ui__filter-panel { position: absolute !important; width: 1px !important; height: 1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; }
    .pagefind-ui .pagefind-ui__drawer { padding: 0 1rem 1rem !important; overflow-y: auto !important; flex: 1 !important; min-height: 0 !important; }
    .pagefind-ui .pagefind-ui__result-link { color: var(--reso-blue) !important; font-weight: 600 !important; }
    .pagefind-ui .pagefind-ui__result-excerpt { font-size: 0.8125rem !important; color: var(--reso-gray-600) !important; line-height: 1.5 !important; }
    .pagefind-ui .pagefind-ui__result-tags { display: none !important; }
    .pagefind-ui .pagefind-ui__result { border-color: var(--reso-gray-200) !important; padding: 0.75rem 0 !important; }
    .dd-result-version { display: inline-block; font-size: 0.625rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; padding: 0.125rem 0.4375rem; border-radius: 0.1875rem; background: var(--reso-gray-100); color: var(--reso-gray-500); margin-left: 0.5rem; vertical-align: middle; }
    .dd-search-welcome { display: none; text-align: center; padding: 2rem 1rem 3rem; padding-top: 2rem; color: var(--reso-gray-500); font-size: 0.9375rem; flex: 1; align-items: center; justify-content: flex-start; flex-direction: column; }
    .dd-search-welcome.visible { display: flex; }
    .dd-search-welcome-icon { font-size: 2rem; margin-bottom: 0.75rem; opacity: 0.6; }
    .dd-search-welcome p { margin: 0 0 0.5rem; line-height: 1.5; }
    .dd-search-hint { font-size: 0.75rem; opacity: 0.7; }
    .dd-search-hint kbd { display: inline-block; padding: 0.125rem 0.375rem; font-size: 0.6875rem; font-family: inherit; background: var(--reso-gray-200); border: 1px solid var(--reso-gray-300); border-radius: 0.25rem; }
    html.dark .dd-search-welcome { color: #a0aec0; }
    html.dark .dd-search-hint kbd { background: #2d3748; border-color: #4a5568; color: #a0aec0; }
    .dd-search-empty { display: none; text-align: center; padding: 3rem 1rem; color: var(--reso-gray-500); font-size: 0.875rem; }
    .dd-search-empty.visible { display: block; }
    html.dark .dd-search-empty { color: #a0aec0; }
    html.dark .search-modal { background: #1e293b !important; }
    html.dark .pagefind-ui .pagefind-ui__search-input { background: #2d3748 !important; border-color: #4a5568 !important; color: #e2e8f0 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-input::placeholder { color: #718096 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-clear { color: #a0aec0 !important; }
    html.dark .pagefind-ui .pagefind-ui__search-clear:hover { color: #e2e8f0 !important; }
    html.dark .dd-search-meta { border-color: #4a5568; }
    html.dark .pagefind-ui .pagefind-ui__result-link { color: #63b3ed !important; }
    html.dark .pagefind-ui .pagefind-ui__result-excerpt { color: #a0aec0 !important; }
    html.dark .pagefind-ui .pagefind-ui__result { border-color: #4a5568 !important; }
    html.dark .dd-search-filter-pill { background: transparent; border-color: #4a5568; color: #a0aec0; }
    html.dark .dd-search-filter-pill:hover { border-color: #63b3ed; color: #63b3ed; }
    html.dark .dd-search-filter-pill.active { background: var(--reso-blue); border-color: var(--reso-blue); color: white; }
    html.dark .dd-result-version { background: #2d3748; color: #a0aec0; }`;
}

function getLandingJS(searchOrder) {
  return `${searchOrderJS(searchOrder)}    document.addEventListener('DOMContentLoaded', function() {
      // Pagefind search
      var activeFilter = '';
      var pfUI = null;
      var searchEl = document.getElementById('search');
      var modalEl = document.getElementById('searchModal');
      var countEl = null;
      var filtersEl = null;
      var ddCustomInput = null;
      var observer = null;

      function initPagefind() {
        pfUI = new PagefindUI({
          element: '#search', showSubResults: false, showImages: false, resetStyles: false,
          processResult: function(result) {
            var parts = [];
            if (result.meta && result.meta.description) parts.push(result.meta.description);
            if (result.meta && result.meta.date) parts.push(result.meta.date);
            var line1 = parts.join(' &middot; ');
            var def = (result.meta && result.meta.definition) ? result.meta.definition : '';
            result.excerpt = (line1 && def) ? line1 + '<br>' + def : (line1 || def || result.excerpt);
            return result;
          }
        });

        var form = searchEl.querySelector('.pagefind-ui__form');
        if (form) {
          var tpl = document.getElementById('searchFiltersTemplate');
          var clone = tpl.content.cloneNode(true);
          var drawer = form.querySelector('.pagefind-ui__drawer');
          if (drawer) form.insertBefore(clone, drawer);
          else form.appendChild(clone);
          filtersEl = form.querySelector('.dd-search-filters');
          countEl = form.querySelector('.dd-search-count');

          if (filtersEl) {
            filtersEl.querySelectorAll('.dd-search-filter-pill').forEach(function(b) {
              b.classList.toggle('active', b.dataset.version === activeFilter);
            });
            filtersEl.addEventListener('click', function(e) {
              var btn = e.target.closest('.dd-search-filter-pill');
              if (!btn) return;
              filtersEl.querySelectorAll('.dd-search-filter-pill').forEach(function(b) { b.classList.remove('active'); });
              btn.classList.add('active');
              activeFilter = btn.dataset.version;
              applyFilter(activeFilter);
              var welcomeText = document.getElementById('ddSearchWelcomeText');
              if (welcomeText) {
                welcomeText.textContent = activeFilter
                  ? 'Search across Data Dictionary ' + activeFilter + ' resources, fields and lookup values.'
                  : 'Search across all Data Dictionary resources, fields and lookup values.';
              }
            });
          }
        }

        // Custom input overlay: user types here, we normalize and proxy to Pagefind
        var pfInput = searchEl.querySelector('.pagefind-ui__search-input');
        if (pfInput) {
          pfInput.style.position = 'absolute';
          pfInput.style.opacity = '0';
          pfInput.style.pointerEvents = 'none';
          var customInput = document.createElement('input');
          customInput.type = 'text';
          customInput.placeholder = 'Search...';
          customInput.className = 'dd-search-input';
          pfInput.parentNode.insertBefore(customInput, pfInput);
          ddCustomInput = customInput;

          function clearSearch() {
            customInput.value = '';
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var emptyEl = document.getElementById('ddSearchEmpty');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.add('visible');
            if (emptyEl) emptyEl.classList.remove('visible');
            if (drawerEl) drawerEl.style.display = 'none';
            if (countEl) countEl.textContent = '';
            pfUI.triggerSearch('');
          }

          var normDebounce = null;
          customInput.addEventListener('input', function() {
            var raw = customInput.value;
            var hasQuery = raw.trim().length > 0;
            if (!hasQuery) { clearSearch(); return; }
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var emptyEl = document.getElementById('ddSearchEmpty');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.remove('visible');
            if (emptyEl) emptyEl.classList.remove('visible');
            if (drawerEl) drawerEl.style.display = '';
            clearTimeout(normDebounce);
            normDebounce = setTimeout(function() {
              var normalized = customInput.value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
              if (normalized) pfUI.triggerSearch(normalized);
            }, 150);
          });

          // Sync Pagefind's Clear button with our custom input
          var clearBtn = searchEl.querySelector('.pagefind-ui__search-clear');
          if (clearBtn) {
            clearBtn.addEventListener('click', function() { clearSearch(); customInput.focus(); });
          }
        }

        var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
        if (drawerEl) {
          drawerEl.addEventListener('scroll', function() {
            if (drawerEl.scrollTop + drawerEl.clientHeight >= drawerEl.scrollHeight - 300) {
              var btn = searchEl.querySelector('.pagefind-ui__button');
              if (btn) btn.click();
            }
          });
        }

        var processing = false;
        observer = new MutationObserver(function() {
          if (processing) return;
          processing = true;
          requestAnimationFrame(function() {
            searchEl.querySelectorAll('.pagefind-ui__result-link:not([data-badge])').forEach(function(link) {
              link.setAttribute('data-badge', '1');
              var url = link.getAttribute('href') || '';
              var m = url.match(/\\/DD(\\d+\\.\\d+)\\//);
              if (m) {
                var badge = document.createElement('span');
                badge.className = 'dd-result-version';
                badge.textContent = 'DD ' + m[1];
                link.appendChild(badge);
              }
            });
            // Exact-name matches go first, in a fixed order (search-ranking.mjs)
            var query = ddCustomInput ? ddCustomInput.value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() : '';
            var resultsList = searchEl.querySelector('.pagefind-ui__results');
            if (query && resultsList) {
              var items = Array.from(resultsList.querySelectorAll('.pagefind-ui__result'));
              var hrefs = items.map(function(item) {
                var link = item.querySelector('.pagefind-ui__result-link');
                return link ? link.getAttribute('href') || '' : '';
              });
              var order = orderSearchResults(hrefs, query, SEARCH_ORDER_OPTIONS);
              if (order.some(function(index, position) { return index !== position; })) {
                observer.disconnect();
                order.forEach(function(index) { resultsList.appendChild(items[index]); });
                observer.observe(searchEl, { childList: true, subtree: true });
              }
            }
            var hasQuery = ddCustomInput && ddCustomInput.value.trim().length > 0;
            var msg = searchEl.querySelector('.pagefind-ui__message');
            var emptyEl = document.getElementById('ddSearchEmpty');
            if (msg && countEl) {
              if (!hasQuery) {
                countEl.textContent = '';
                if (emptyEl) emptyEl.classList.remove('visible');
              } else {
                var txt = msg.textContent || '';
                var cm = txt.match(/(\\d+)\\s+result/);
                var count = cm ? parseInt(cm[1], 10) : -1;
                var newCount = count > 0 ? count + ' results' : '';
                if (countEl.textContent !== newCount) countEl.textContent = newCount;
                if (emptyEl) emptyEl.classList.toggle('visible', count === 0);
              }
            }
            var dEl = searchEl.querySelector('.pagefind-ui__drawer');
            var loadBtn = searchEl.querySelector('.pagefind-ui__button');
            if (dEl && loadBtn && dEl.scrollHeight <= dEl.clientHeight) {
              setTimeout(function() { loadBtn.click(); }, 50);
            }
            processing = false;
          });
        });
        observer.observe(searchEl, { childList: true, subtree: true });

        if (activeFilter) {
          pfUI.triggerFilters({ 'dd-version': [activeFilter] });
        }
      }

      function applyFilter(version) {
        if (!pfUI) return;
        if (version) {
          pfUI.triggerFilters({ 'dd-version': [version] });
        } else {
          pfUI.triggerFilters({});
        }
        var raw = ddCustomInput ? ddCustomInput.value : '';
        if (raw) {
          pfUI.triggerSearch(raw.replace(/[^a-zA-Z0-9]/g, '').toLowerCase());
        }
      }

      var s = document.createElement('script');
      s.src = '/pagefind/pagefind-ui.js';
      s.onload = function() { if (typeof PagefindUI !== 'undefined') initPagefind(); };
      document.head.appendChild(s);

      // Header hamburger
      document.getElementById('menuToggle').addEventListener('click', function() {
        document.getElementById('headerNav').classList.toggle('open');
      });

      // Search modal
      var overlay = document.getElementById('searchOverlay');
      function openSearch() {
        overlay.classList.add('active');
        document.body.classList.add('search-open');
        setTimeout(function() {
          if (ddCustomInput) {
            ddCustomInput.focus();
            var hasQuery = ddCustomInput.value.trim().length > 0;
            var welcomeEl = document.getElementById('ddSearchWelcome');
            var drawerEl = searchEl.querySelector('.pagefind-ui__drawer');
            if (welcomeEl) welcomeEl.classList.toggle('visible', !hasQuery);
            if (drawerEl) drawerEl.style.display = hasQuery ? '' : 'none';
            if (!hasQuery && countEl) countEl.textContent = '';
          }
        }, 100);
      }
      function closeSearch() {
        overlay.classList.remove('active');
        document.body.classList.remove('search-open');
      }
      document.getElementById('heroSearch').addEventListener('click', openSearch);
      overlay.addEventListener('click', function(e) { if (e.target === overlay) closeSearch(); });
      document.addEventListener('keydown', function(e) {
        if (e.key === '/' && !e.ctrlKey && !e.metaKey && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
          e.preventDefault();
          openSearch();
        }
        if (e.key === 'Escape') closeSearch();
      });

      // Theme toggle
      document.getElementById('themeToggle').addEventListener('click', function() {
        var isDark = document.documentElement.classList.toggle('dark');
        localStorage.setItem('dd-theme', isDark ? 'dark' : 'light');
      });
    });`;
}

// ---------------------------------------------------------------------------
// Full HTML Page Template
// ---------------------------------------------------------------------------

function wrapPage(title, version, sidebarHtml, contentHtml, allVersions, { pagefindWeight, description: customDesc } = {}) {
  const versionOptions = allVersions
    .map(
      v =>
        `<option value="${v.version}"${v.version === version ? ' selected' : ''}>${escapeHtml(v.label)}${v.draft ? ' (DRAFT)' : ''}</option>`,
    )
    .join('\n          ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
  <title>${escapeHtml(title)} - RESO Data Dictionary</title>
  <meta name="description" content="${escapeHtml(customDesc || title + ' \u2013 RESO Data Dictionary documentation')}">
  <meta property="og:title" content="${escapeHtml(title)} - RESO Data Dictionary">
  <meta property="og:description" content="${escapeHtml(customDesc || title + ' \u2013 RESO Data Dictionary documentation')}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="RESO Data Dictionary">
  <meta property="og:image" content="https://www.reso.org/wp-content/uploads/2020/06/RESO-Logo-Fullname_Horizontal_Blue.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(title)} - RESO Data Dictionary">
  <meta name="twitter:description" content="${escapeHtml(customDesc || title + ' \u2013 RESO Data Dictionary documentation')}">
  <meta name="twitter:image" content="https://www.reso.org/wp-content/uploads/2020/06/RESO-Logo-Fullname_Horizontal_Blue.png">
  <link rel="stylesheet" href="/assets/dd.css">
  <link href="/pagefind/pagefind-ui.css" rel="stylesheet">
  <script>(function(){var t=localStorage.getItem('dd-theme');if(t==='dark'||(t===null&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark');})()</script>
${GTAG_SNIPPET}
</head>
<body data-version="${version}">
  <header class="site-header">
    <a href="/" class="header-logo">
      <img src="/assets/reso-logo-white.png" alt="RESO" />
    </a>
    <button class="menu-toggle" id="menuToggle" type="button" aria-label="Toggle menu">
      <svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
    </button>
    <nav class="header-nav" id="headerNav">
      <a href="/">Home</a>
      <a href="https://reso.org">RESO.org</a>
      <button class="theme-toggle" id="themeToggle" type="button" aria-label="Toggle dark mode">
        <svg class="icon-moon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z"/></svg>
        <svg class="icon-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
      </button>
    </nav>
  </header>

  <div class="dd-layout">
    <aside class="dd-sidebar" id="ddSidebar">
      <div class="dd-sidebar-header">
        <div class="dd-sidebar-title">Data Dictionary</div>
        <select class="dd-version-select" id="ddVersionSelect" onchange="window.location.href='/DD' + this.value + '/'">
          ${versionOptions}
        </select>
      </div>
      <div class="dd-sidebar-search" id="sidebarSearch">
        <svg class="dd-sidebar-search-icon" viewBox="0 0 24 24"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
        <input type="text" id="sidebarSearchInput" name="search" placeholder="Search..." aria-label="Search" readonly />
        <kbd>/</kbd>
      </div>
      ${sidebarHtml}
    </aside>

    <div class="dd-sidebar-overlay" id="ddSidebarOverlay"></div>
    <button class="dd-sidebar-toggle" id="ddSidebarToggle" type="button" aria-label="Toggle sidebar">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
    </button>

    <div class="dd-content" data-pagefind-body data-pagefind-filter="dd-version:${version}" data-pagefind-meta="dd-version:DD ${version}"${pagefindWeight != null ? ` data-pagefind-weight="${pagefindWeight}"` : ''}>
      ${contentHtml}
      <div class="dd-page-generated"><a href="/DD${version}/about/terms/" target="_blank">Terms and Definitions</a><span>Generated ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</span></div>
    </div>
  </div>

  <!-- Search modal -->
  <div class="search-modal-overlay" id="searchOverlay">
    <div class="search-modal" id="searchModal">
      <div id="search"></div>
      <div class="dd-search-welcome visible" id="ddSearchWelcome">
        <div class="dd-search-welcome-icon">\u{1F50D}</div>
        <p id="ddSearchWelcomeText">Search across all Data Dictionary resources, fields and lookup values.</p>
        <p class="dd-search-hint">Press <kbd>Esc</kbd> to close</p>
      </div>
      <div class="dd-search-empty" id="ddSearchEmpty">No results found. Try a different search term or filter.</div>
    </div>
  </div>
  <template id="searchFiltersTemplate">
    <div class="dd-search-meta">
      <div class="dd-search-filters" id="ddSearchFilters">
        <button class="dd-search-filter-pill" data-version="">All</button>
        ${allVersions.map(v => `<button class="dd-search-filter-pill${v.version === version ? ' active' : ''}" data-version="${v.version}">DD ${v.version}</button>`).join('\n        ')}
      </div>
      <div class="dd-search-count" id="ddSearchCount"></div>
    </div>
  </template>

  <footer class="site-footer">
    <p>&copy; ${new Date().getFullYear()} <a href="https://reso.org">Real Estate Standards Organization (RESO)</a>. All rights reserved.</p>
    <p style="margin-top: 0.5rem;">
      <a href="https://github.com/RESOStandards/reso-data-dictionary-documentation">Source</a> &middot;
      <a href="https://www.reso.org/eula/">Terms of Use</a>${DATA_PRIVACY_FOOTER_LINK}
    </p>
  </footer>
${DATA_PRIVACY_DIALOG}

  <script src="/assets/dd.js"></script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Sidebar HTML Generator
// ---------------------------------------------------------------------------

function generateSidebarHtml(
  vCfg,
  data,
  activeResource,
  activePage,
  { anchorGroups = false, activeGroupPath = null, activeLookupName = null, activeBrowseBy = null, activeInfographic = null } = {},
) {
  const { version } = vCfg;
  const allResources = Object.keys(data.resourceMap).sort();
  // Property first, then the rest alphabetically
  const resources = allResources.includes('Property') ? ['Property', ...allResources.filter(r => r !== 'Property')] : allResources;

  // About section (expanded if an about page is active)
  const aboutPages = getAboutPages(version);
  const aboutExpanded = activePage != null;
  let html = `<div class="dd-sidebar-section${aboutExpanded ? ' expanded' : ''}" data-section="about">\n`;
  html += '<div class="dd-sidebar-section-title">About <span class="dd-section-arrow">&#9660;</span></div>\n';
  html += '<ul class="dd-nav-resources">\n';
  for (const page of aboutPages) {
    const isActive = activePage === page.slug;
    html += `<li class="dd-nav-resource"><a href="/DD${version}/about/${page.slug ? `${page.slug}/` : ''}" class="dd-nav-resource-link${isActive ? ' active' : ''}">${escapeHtml(page.title)}</a></li>\n`;
  }
  html += '</ul>\n</div>\n';

  // Resources section (expanded by default unless an about/lookup/browse page is active)
  const resourcesExpanded = !aboutExpanded && !activeLookupName && !activeBrowseBy && activeInfographic == null;
  html += `<div class="dd-sidebar-section${resourcesExpanded ? ' expanded' : ''}" data-section="resources">\n`;
  html += '<div class="dd-sidebar-section-title">Resources <span class="dd-section-arrow">&#9660;</span></div>\n';
  html += '<ul class="dd-nav-resources">\n';
  for (const rn of resources) {
    const fields = data.resourceMap[rn];
    const tree = buildGroupTree(fields);
    const childGroups = Object.keys(tree)
      .filter(k => !k.startsWith('_'))
      .sort();
    const isActive = rn === activeResource;

    html += `<li class="dd-nav-resource${isActive ? ' expanded' : ''}">\n`;
    html += `  <a href="${ddUrl(version, rn)}" class="dd-nav-resource-link${isActive ? ' active' : ''}">${escapeHtml(rn)}</a>\n`;

    if (childGroups.length > 0) {
      html += `  <ul class="dd-nav-groups">\n`;
      html += renderSidebarGroups(version, rn, tree, [], anchorGroups && isActive, isActive ? activeGroupPath : null);
      html += '  </ul>\n';
    }
    html += '</li>\n';
  }
  html += '</ul>\n</div>\n';

  // Lookups section — flat list of all LookupNames
  const lookupNames = Object.keys(data.lookupMap).sort();
  const lookupsExpanded = activeLookupName != null;

  html += `<div class="dd-sidebar-section${lookupsExpanded ? ' expanded' : ''}" data-section="lookups">\n`;
  html += '<div class="dd-sidebar-section-title">Lookups <span class="dd-section-arrow">&#9660;</span></div>\n';
  html += '<ul class="dd-nav-resources">\n';
  for (const ln of lookupNames) {
    const isLnActive = ln === activeLookupName;
    html += `<li class="dd-nav-resource"><a href="/DD${version}/lookups/${encodeURIComponent(ln)}/" class="dd-nav-resource-link${isLnActive ? ' active' : ''}">${escapeHtml(ln)}</a></li>\n`;
  }
  html += '</ul>\n</div>\n';

  // Browse By section (formerly Browse By)
  const browseByExpanded = activeBrowseBy != null;
  html += `<div class="dd-sidebar-section${browseByExpanded ? ' expanded' : ''}" data-section="browse-by">\n`;
  html += '<div class="dd-sidebar-section-title">Browse By <span class="dd-section-arrow">&#9660;</span></div>\n';
  html += '<ul class="dd-nav-resources">\n';
  for (const dim of XREF_DIMENSIONS) {
    const isActive = activeBrowseBy === dim.slug;
    html += `<li class="dd-nav-resource"><a href="/DD${version}/xref/${dim.slug}/" class="dd-nav-resource-link${isActive ? ' active' : ''}">${escapeHtml(dim.label)}</a></li>\n`;
  }
  html += '</ul>\n</div>\n';

  // Infographics section: the overview, then one link per graphic
  const infographicsExpanded = activeInfographic != null;
  html += `<div class="dd-sidebar-section${infographicsExpanded ? ' expanded' : ''}" data-section="${INFOGRAPHICS_SLUG}">\n`;
  html += `<div class="dd-sidebar-section-title">${escapeHtml(INFOGRAPHICS_LABEL)} <span class="dd-section-arrow">&#9660;</span></div>\n`;
  html += '<ul class="dd-nav-resources">\n';
  html += `<li class="dd-nav-resource"><a href="${infographicsUrl(version)}" class="dd-nav-resource-link${activeInfographic === '' ? ' active' : ''}">Overview</a></li>\n`;
  for (const graphic of INFOGRAPHICS) {
    const isActive = activeInfographic === graphic.slug;
    html += `<li class="dd-nav-resource"><a href="${infographicsUrl(version, graphic.slug)}" class="dd-nav-resource-link${isActive ? ' active' : ''}">${escapeHtml(graphic.title)}</a></li>\n`;
  }
  html += '</ul>\n</div>\n';

  return html;
}

/** The infographics overview for a version, or one graphic's page. */
const infographicsUrl = (version, slug = '') => `/DD${version}/${INFOGRAPHICS_SLUG}/${slug ? `${slug}/` : ''}`;

/**
 * The infographics overview, a card per graphic. The graphics describe industry usage rather than one version, so
 * every version carries the same section, under its own sidebar.
 */
function generateInfographicsPages(vCfg, data, allVersions) {
  const { version, label } = vCfg;
  const dir = join(OUTPUT_DIR, `DD${version}`, INFOGRAPHICS_SLUG);
  mkdirSync(dir, { recursive: true });

  let html = breadcrumbHtml(version, label, [{ label: INFOGRAPHICS_LABEL }]);
  html += `<div class="dd-page-header"><h1>${escapeHtml(INFOGRAPHICS_LABEL)}</h1>`;
  html += '<p class="dd-page-subtitle">How the industry uses the Data Dictionary, drawn from the Industry Aggregates</p></div>';
  if (INFOGRAPHICS.length === 0) {
    html += '<div class="dd-callout">The first infographics are on their way. Each will show how widely a part of the Data Dictionary is used across the markets in the Industry Aggregates.</div>';
  } else {
    html += '<div class="dd-resource-grid">';
    for (const graphic of INFOGRAPHICS) {
      html += `<a href="${infographicsUrl(version, graphic.slug)}" class="dd-resource-card">`;
      html += `<h3>${escapeHtml(graphic.title)}</h3>`;
      html += `<span class="dd-resource-count">${escapeHtml(graphic.summary)}. ${escapeHtml(graphic.dataRun)}.</span>`;
      html += '</a>';
    }
    html += '</div>';
  }

  const sidebarHtml = generateSidebarHtml(vCfg, data, null, null, { activeInfographic: '' });
  const overview = wrapPage(`${INFOGRAPHICS_LABEL} - ${label}`, version, sidebarHtml, html, allVersions);
  writeFileSync(join(dir, 'index.html'), overview);
  // The section's root, /infographics/, is the current version's overview: the graphics describe industry usage
  // rather than one version, so the address to share is the unversioned one. Search indexes the versioned copy only.
  if (version === ACTIVE_VERSION.version) {
    writeFileSync(join(OUTPUT_DIR, INFOGRAPHICS_SLUG, 'index.html'), overview.replace(' data-pagefind-body', ''));
  }

  // One page per graphic: the graphic itself, embedded at its full height, with a link to open it on its own.
  for (const graphic of INFOGRAPHICS) {
    const src = `/${INFOGRAPHICS_SLUG}/${graphic.file}`;
    let page = breadcrumbHtml(version, label, [{ label: INFOGRAPHICS_LABEL, url: infographicsUrl(version) }, { label: graphic.title }]);
    page += `<div class="dd-page-header"><h1>${escapeHtml(graphic.title)}</h1>`;
    page += `<p class="dd-page-subtitle">${escapeHtml(graphic.dataRun)} &ndash; <a href="${src}" class="dd-field-link" target="_blank" rel="noopener">Open it on its own page</a></p></div>`;
    page += `<iframe class="dd-infographic" src="${src}" title="${escapeHtml(graphic.title)}" loading="lazy" onload="this.style.height=this.contentWindow.document.documentElement.scrollHeight+'px'"></iframe>`;
    const graphicDir = join(dir, graphic.slug);
    mkdirSync(graphicDir, { recursive: true });
    const graphicSidebar = generateSidebarHtml(vCfg, data, null, null, { activeInfographic: graphic.slug });
    writeFileSync(
      join(graphicDir, 'index.html'),
      wrapPage(`${graphic.title} - ${INFOGRAPHICS_LABEL} - ${label}`, version, graphicSidebar, page, allVersions),
    );
  }
  return 1 + INFOGRAPHICS.length;
}

/** The graphics themselves, copied once to the site root, where every version's pages embed them. */
function copyInfographics() {
  const out = join(OUTPUT_DIR, INFOGRAPHICS_SLUG);
  mkdirSync(out, { recursive: true });
  for (const graphic of INFOGRAPHICS) {
    writeFileSync(join(out, graphic.file), readFileSync(join(INFOGRAPHICS_SOURCE_DIR, graphic.file)));
  }
}

function renderSidebarGroups(version, resourceName, tree, path, anchorOnly, activeGroupPath) {
  const childGroups = Object.keys(tree)
    .filter(k => !k.startsWith('_'))
    .sort();
  let html = '';

  for (const group of childGroups) {
    const groupPath = [...path, group];
    const groupId = `group-${groupPath.join('-')}`;
    const subGroups = Object.keys(tree[group]).filter(k => !k.startsWith('_'));
    const href = anchorOnly ? `#${groupId}` : `${ddUrl(version, resourceName)}#${groupId}`;

    // Check if this group is on the active path
    const isOnActivePath =
      activeGroupPath != null && activeGroupPath.length >= groupPath.length && groupPath.every((seg, i) => seg === activeGroupPath[i]);
    const isActiveGroup = activeGroupPath != null && activeGroupPath.length === groupPath.length && isOnActivePath;

    const classes = ['dd-nav-group'];
    if (subGroups.length > 0) classes.push('has-children');
    if (isOnActivePath && subGroups.length > 0) classes.push('expanded');

    html += `    <li class="${classes.join(' ')}">\n`;
    html += `      <a href="${href}" class="dd-nav-group-link${isActiveGroup ? ' active' : ''}">${escapeHtml(group)}</a>\n`;
    if (subGroups.length > 0) {
      html += `      <ul class="dd-nav-subgroups">\n`;
      html += renderSidebarGroups(version, resourceName, tree[group], groupPath, anchorOnly, activeGroupPath);
      html += '      </ul>\n';
    }
    html += '    </li>\n';
  }
  return html;
}

// ---------------------------------------------------------------------------
// About Pages Configuration
// ---------------------------------------------------------------------------

function getAboutPages(version) {
  const pages = [
    { slug: '', title: 'Introduction' },
    { slug: 'changelog', title: 'Change Log' },
    { slug: 'certification', title: 'Certification' },
    { slug: 'terms', title: 'Terms and Definitions' },
    { slug: 'deprecated', title: 'Deprecated Fields' },
    { slug: 'resources', title: 'Resource Summary' },
    { slug: 'search-tips', title: 'Search Tips' },
  ];
  if (version === '2.0' || version === '2.1') {
    pages.splice(1, 0, { slug: 'release-guide', title: 'Release Guide' });
  }
  // The workflow is about how DD 2.x flags are decided, so legacy versions do not carry it.
  if (!VERSIONS.find(v => v.version === version)?.legacy) {
    pages.splice(pages.findIndex(p => p.slug === 'certification') + 1, 0, { slug: 'fast-track', title: 'Fast Track Mapping Workflow' });
  }
  return pages;
}

function generateAboutPages(vCfg, data, allVersions) {
  const { version, label, approved } = vCfg;
  const is20 = version === '2.0' || version === '2.1';
  const aboutDir = join(OUTPUT_DIR, `DD${version}`, 'about');
  mkdirSync(aboutDir, { recursive: true });

  const pages = getAboutPages(version);
  let pageCount = 0;

  for (const page of pages) {
    const contentHtml = generateAboutContent(page.slug, vCfg, data, is20);
    const bc = page.slug
      ? breadcrumbHtml(version, label, [{ label: 'About', url: `/DD${version}/about/` }, { label: page.title }])
      : breadcrumbHtml(version, label, [{ label: 'About' }]);

    let html = bc;
    html += `<div class="dd-page-header"><h1>${escapeHtml(page.title)}</h1>`;
    html += `<p class="dd-page-subtitle">${escapeHtml(label)} Documentation</p></div>`;
    html += contentHtml;

    const sidebarHtml = generateSidebarHtml(vCfg, data, null, page.slug);
    const dir = page.slug ? join(aboutDir, page.slug) : aboutDir;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), wrapPage(`${page.title} - ${label}`, version, sidebarHtml, html, allVersions));
    pageCount++;
  }
  return pageCount;
}

function generateAboutContent(slug, vCfg, data, is20) {
  switch (slug) {
    case '':
      return aboutIntroduction(vCfg);
    case 'changelog':
      return aboutChangelog(vCfg, is20);
    case 'certification':
      return aboutCertification();
    case 'fast-track':
      return aboutFastTrack(vCfg, data);
    case 'terms':
      return aboutTerms();
    case 'deprecated':
      return aboutDeprecated(vCfg);
    case 'resources':
      return aboutResources(vCfg, data);
    case 'search-tips':
      return aboutSearchTips();
    case 'release-guide':
      return aboutReleaseGuide();
    default:
      return '<p>Page not found.</p>';
  }
}

function aboutIntroduction(vCfg) {
  const { version, label, approved } = vCfg;
  let html = '<div class="dd-about-section">';
  html += '<h2>Purpose</h2>';
  html +=
    '<p>The RESO Data Dictionary is a common reference for fields and lookups (enumerations) found in RESO-certified data sources. It provides universal guidelines for MLS listing input modules. Standardized terminology prevents implementation errors, eases field mapping and fosters innovation across the real estate industry.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Structure</h2>';
  html += '<p>The Data Dictionary is organized in a hierarchy:</p>';
  html += '<div class="dd-about-cards">';
  html += '<div class="dd-about-card"><h3>Resources</h3><p>Top-level categories such as Property, Member, Office and Media</p></div>';
  html += '<div class="dd-about-card"><h3>Groups</h3><p>Logical groupings of related fields within a resource</p></div>';
  html += '<div class="dd-about-card"><h3>Fields</h3><p>Individual data elements with names, types and definitions</p></div>';
  html += '<div class="dd-about-card"><h3>Lookups</h3><p>Enumerations of valid values for fields that accept a controlled list</p></div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Contributing</h2>';
  html += '<p>Proposed additions to the Data Dictionary require the following:</p>';
  html += '<ul>';
  html += '<li>Name following RESO naming conventions</li>';
  html += '<li>Definition describing the element</li>';
  html += '<li>Data type and maximum length</li>';
  html += '<li>Lookups, if applicable</li>';
  html += '<li>Justification and utilization metrics</li>';
  html += '<li>Review for duplication with existing elements</li>';
  html += '</ul>';
  html += '<p>Contact <a href="mailto:info@reso.org">info@reso.org</a> for more information about the contribution process.</p>';
  html += '</div>';

  if (vCfg.approved) {
    html += `<div class="dd-callout"><strong>${escapeHtml(vCfg.label)}</strong> was approved on ${escapeHtml(vCfg.approved)}.</div>`;
  }

  return html;
}

function aboutChangelog(vCfg, is20) {
  let html = '';

  if (vCfg.version === '2.1') {
    html += '<div class="dd-about-section">';
    html += '<h2>DD 2.1 Changes (2025\u20132026)</h2>';
    html += '<ul>';
    html += '<li>Renamed 12 unit fields from plural to singular (e.g., <code>AirRightsUnits</code> \u2192 <code>AirRightsUnit</code>)</li>';
    html += '<li>Changed <strong>LookupStatus</strong> from "Open" to "Open with Enumerations" for 42 fields</li>';
    html += '<li>Removed <strong>Association</strong> group duplication from Association Resource fields</li>';
    html += '<li>Removed <strong>RepeatingElement</strong> references and RETS verbiage from definitions</li>';
    html += '<li>Definition spelling corrections for both fields and lookups</li>';
    html += '<li>Four expansion fields renamed for pluralization consistency</li>';
    html += '<li>Data type corrections on expansion fields</li>';
    html += '</ul>';
    html += '</div>';
  }

  if (is20) {
    html += '<div class="dd-about-section">';
    html += '<h2>DD 2.0 Changes (2021\u20132024)</h2>';
    html += '<ul>';
    html += '<li>Added <strong>ArchitecturalStyle</strong> field</li>';
    html +=
      '<li>Added showing resources: <strong>ShowingAvailability</strong>, <strong>ShowingAppointment</strong> and <strong>ShowingRequest</strong></li>';
    html += '<li>Added <strong>French Canadian</strong> display names</li>';
    html += '<li>Added <strong>PropertyTimeZone</strong> field</li>';
    html += '<li>Deprecated repeating element <em>[type]</em> fields</li>';
    html += '<li>Deprecated <strong>KeyNumeric</strong> fields</li>';
    html += '<li>Stricter standard enforcement and certification tooling</li>';
    html += '</ul>';
    html += '</div>';
  }

  html += '<div class="dd-about-section">';
  html += '<h2>DD 1.7 Changes (2017\u20132021)</h2>';
  html += '<ul>';
  html +=
    '<li>Added new resources: <strong>Queue</strong>, <strong>Rules</strong>, <strong>SocialMedia</strong> and <strong>OtherPhone</strong></li>';
  html += '<li>Added approximately 750 new lookup values</li>';
  html += '<li>Added <strong>Spanish Standard Names</strong></li>';
  html += '<li>Renamed <strong>PropertyID</strong> to <strong>UniversalPropertyId</strong></li>';
  html += '<li>Board approved <strong>December 2018</strong></li>';
  html += '</ul>';
  html += '</div>';

  return html;
}

function aboutCertification() {
  let html = '<div class="dd-about-section">';
  html += '<h2>Certification Model</h2>';
  html +=
    '<p>RESO replaced the previous metallic-tier certification system with a <strong>Core + Endorsements</strong> model. Core certification aligns with the RESO Web API specification and ensures baseline compliance.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Endorsements</h2>';
  html += '<div class="dd-about-cards">';
  html += '<div class="dd-about-card"><h3>IDX Payload</h3><p>Fields required for Internet Data Exchange</p></div>';
  html += '<div class="dd-about-card"><h3>BBO Payload</h3><p>Fields required for Broker Back Office operations</p></div>';
  html += '<div class="dd-about-card"><h3>JSON DD</h3><p>Data Dictionary metadata served via JSON</p></div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Process</h2>';
  html += '<ul>';
  html += '<li>Certifications expire after two Data Dictionary versions</li>';
  html += '<li>Testing is conducted using RESO certification tools</li>';
  html += '<li>Contact <a href="mailto:dev@reso.org">dev@reso.org</a> for certification inquiries</li>';
  html += '</ul>';
  html += '</div>';

  return html;
}

/**
 * Fast Track Mapping Workflow, the About page: what happens when certification flags a resource, field,
 * expansion or lookup value a provider sends, as two ladders of yes/no questions with Data Dictionary 2.1
 * examples. An example element links to its page in this version when the version has it.
 */
function aboutFastTrack(vCfg, data) {
  const { version } = vCfg;
  const hasResource = rn => Boolean(data.resourceMap[rn]);
  const hasField = (rn, fn) => (data.resourceMap[rn] || []).some(f => f.StandardName === fn);
  const hasValue = (ln, value) => (data.lookupMap[ln] || []).some(v => v.StandardLookupValue === value);
  const pill = (text, kind, href) =>
    href
      ? `<a class="dd-ftw-pill dd-ftw-${kind}" href="${href}">${escapeHtml(text)}</a>`
      : `<span class="dd-ftw-pill dd-ftw-${kind}">${escapeHtml(text)}</span>`;
  const local = text => pill(text, 'loc');
  const synonym = text => pill(text, 'loc dd-ftw-no');
  const resource = rn => pill(rn, 'dd', hasResource(rn) ? ddUrl(version, rn) : undefined);
  const field = (rn, fn) => pill(fn, 'dd', hasField(rn, fn) ? ddUrl(version, rn, fn) : undefined);
  const value = (ln, v) => pill(v, 'dd', hasValue(ln, v) ? ddUrl(version, 'lookups', ln, v) : undefined);
  const arrow = '<span class="dd-ftw-op" aria-label="maps to">&rarr;</span>';
  const fieldKey = (rn, fn, kind) =>
    `<div class="dd-ftw-ex-k">${hasField(rn, fn) ? `<a href="${ddUrl(version, rn, fn)}">${escapeHtml(fn)}</a>` : escapeHtml(fn)}${kind ? `<em>${kind}</em>` : ''}</div>`;
  const example = (key, pills, caption) =>
    `<div class="dd-ftw-ex">${key}<div class="dd-ftw-ex-v">${pills}</div>${caption ? `<div class="dd-ftw-ex-c">${caption}</div>` : ''}</div>`;
  const card = (kind, tag, title, body, examples) =>
    `<article class="dd-ftw-card dd-ftw-${kind}"><span class="dd-ftw-tag">${tag}</span><h3>${title}</h3>${body}${examples ? `<div class="dd-ftw-exs">${examples}</div>` : ''}</article>`;
  const step = (question, hint, outcome) =>
    `<div class="dd-ftw-step"><div class="dd-ftw-qcol"><div class="dd-ftw-q"><strong>${question}</strong><span>${hint}</span></div></div><div class="dd-ftw-yes"><b>Yes</b><span class="dd-ftw-sr"> If yes:</span></div>${outcome}</div>`;
  const next = note =>
    `<div class="dd-ftw-next${note ? ' has-note' : ''}"><b>No</b><span class="dd-ftw-sr"> If no, the next question.</span>${note ? `<span class="dd-ftw-note">${note}</span>` : ''}</div>`;
  const end = outcome => `<div class="dd-ftw-end"><span class="dd-ftw-sr">Otherwise:</span>${outcome}</div>`;
  const statusCount = (data.lookupMap.StandardStatus || []).length;

  let html = '<div class="dd-ftw">';
  html += '<div class="dd-about-section">';
  html +=
    '<p>When certification flags a resource, field, expansion or lookup value that a provider sends, these questions decide what happens next. They summarize the Fast Track Mapping Workflow. The examples are from Data Dictionary 2.1.</p>';
  html += '<div class="dd-ftw-legend" aria-label="Legend">';
  html += `<span>${local('Local')} The provider&rsquo;s own name or value</span>`;
  html += `<span>${pill('Standard', 'dd')} A Data Dictionary element</span>`;
  html += `<span>${synonym('Synonym')} Cannot stay</span>`;
  html += '</div>';
  html += '<div class="dd-ftw-start"><strong>Certification flags something a provider sends</strong><span>Is it a name or a lookup value?</span>';
  html += '<nav aria-label="Start"><a href="#ftw-names">A resource, field or expansion name</a><a href="#ftw-values">A lookup value</a></nav></div>';
  html += '</div>';

  // Names
  html += '<div class="dd-about-section" id="ftw-names"><h2>A Resource, Field or Expansion Name</h2><div class="dd-ftw-ladder">';
  html += step(
    'Is it a field the Data Dictionary records as a synonym of a standard field?',
    'Expansions are fields, so their recorded synonyms count too.',
    card(
      'stop',
      'Disallowed',
      'Serve the standard field',
      '<p>A disallowed synonym cannot stay, even as a local field.</p>',
      example('<div class="dd-ftw-ex-k">Property field</div>', `${synonym('ListingStatus')}${arrow}${field('Property', 'MlsStatus')}`) +
        example(
          '<div class="dd-ftw-ex-k">Property expansion</div>',
          `${synonym('GreenBuildingRating')}${arrow}${field('Property', 'GreenBuildingVerifications')}`,
        ),
    ),
  );
  html += next();
  html += step(
    'Can it map to a Data Dictionary resource or field?',
    'A local resource or field that a standard one covers.',
    card(
      'keep',
      'Map and keep',
      'It must map, and the local one may stay',
      '<p>Serve the Data Dictionary resource or field. The provider may keep its local one alongside it.</p>',
      example(
        '<div class="dd-ftw-ex-k">Resource</div>',
        `${local('Listing')}${arrow}${resource('Property')}`,
        'A Listing resource that looks like the Property resource is flagged and must map. Listing may stay alongside it.',
      ) + example('<div class="dd-ftw-ex-k">Resource</div>', `${local('Agent')}${arrow}${resource('Member')}`),
    ),
  );
  html += next();
  html += end(
    card(
      'keep',
      'May stay',
      'Local resources and fields may stay',
      '<p>Providers may always add resources and fields the Data Dictionary does not have. A local name for a standard expansion may stay, as long as the standard expansion is provided too.</p>',
    ),
  );
  html += '</div></div>';

  // Lookup values
  html += '<div class="dd-about-section" id="ftw-values"><h2>A Lookup Value</h2><div class="dd-ftw-ladder">';
  html += step(
    'Is the enumeration closed?',
    'A closed enumeration takes no local values.',
    card(
      'stop',
      'Required',
      'Data Dictionary values only',
      '',
      example(
        fieldKey('Property', 'StandardStatus', 'closed &middot; single'),
        `${value('StandardStatus', 'Active')}${value('StandardStatus', 'Pending')}${value('StandardStatus', 'Closed')}<span class="dd-ftw-op">&hellip;</span>`,
        `Only its ${statusCount} values. A local status goes in MlsStatus, and each one maps to a single StandardStatus.`,
      ),
    ),
  );
  html += next();
  html += step(
    'Does a Data Dictionary value&rsquo;s definition cover it?',
    'The same thing, or a more specific kind of it.',
    card(
      'keep',
      'Map and keep',
      'Send the Data Dictionary value and keep the local one',
      '<p>In a multiple enumeration the local value may stay alongside it. In a single enumeration the standard field carries the Data Dictionary value, and the local value may go in a local field.</p>',
      example(
        fieldKey('Property', 'FireplaceFeatures', 'multiple'),
        `${local('Pellet Insert')}${arrow}${value('FireplaceFeatures', 'Insert')}`,
        'Insert is &ldquo;a device inserted into an existing masonry or prefabricated fireplace,&rdquo; so it covers a pellet insert. Insert is sent, and Pellet Insert may stay alongside it.',
      ) +
        example(
          fieldKey('Property', 'PropertyType', 'single'),
          `${local('Special Residential')}${arrow}${value('PropertyType', 'Residential')}`,
          'Residential goes in PropertyType. Special Residential may go in a local field.',
        ),
    ),
  );
  html += next('Check the definition, not the name. A Garden Tub is not a Soaking Tub.');
  html += step(
    'Is it more general than the Data Dictionary&rsquo;s values?',
    'A broader term than any standard value.',
    card(
      'keep',
      'Map where supported',
      'Map to the specific value the data supports',
      '<p>A general term in common use that the Data Dictionary does not have is considered case by case.</p>',
      example(
        fieldKey('Property', 'LotFeatures', 'multiple'),
        `${local('Sprinklers')}${arrow}${value('LotFeatures', 'Sprinklers In Front')}`,
        'Sprinklers is broader than Sprinklers In Front or Sprinklers In Rear. Sprinklers may stay, and Sprinklers In Front is sent alongside it only when the listing says the sprinklers are in front.',
      ),
    ),
  );
  html += next();
  html += end(
    card(
      'ft',
      'Fast Track',
      'No Data Dictionary value fits: send it to Fast Track',
      '<p>Every case starts with usage analysis across providers and markets. It presents the facts. Usage alone does not decide; it is analyzed in the groups.</p>' +
        '<p>What Fast Track approves is for the next major version. Providers may adopt it now, and certification warns them about approved items that will affect them.</p>',
    ),
  );
  html += '</div></div>';

  // Versions and decisions
  html += '<div class="dd-about-section"><h2>Versions and Decisions</h2><div class="dd-ftw-rules">';
  html +=
    '<div class="dd-ftw-rule"><h3>Today&rsquo;s mappings are frozen</h3><p>The Fast Track mappings providers are flagged on today were approved before DD 2.0 was ratified.</p><p>Changing one would change the testing rules on an existing element, which only a major version may do. A request to change one comes back to Fast Track.</p></div>';
  html +=
    '<div class="dd-ftw-rule"><h3>When the flag itself is wrong</h3><p><strong>False positive.</strong> A provider fails when it should pass. RESO fixes it.</p><p><strong>False negative.</strong> A provider passes when it should fail. It goes to the Transport Workgroup.</p></div>';
  html +=
    '<div class="dd-ftw-rule"><h3>Never a reason by itself</h3><p>Being more specific is never, by itself, a reason to ignore a flag.</p><p>Usage alone does not decide. It is analyzed in the groups.</p></div>';
  html +=
    '<div class="dd-ftw-rule"><h3>Existing ignores and the monthly review</h3><p>Existing ignores stay in force through DD 2.x. Revisiting them is a DD 3.0 question.</p><p>Each month, RESO brings the items sent to Fast Track, with their review history and significant comments.</p></div>';
  html += '</div>';
  html +=
    '<p class="dd-ftw-source">Source: RESO Fast Track Mapping Workflow. Element names, definitions and enumeration types from Data Dictionary 2.1.</p>';
  html += '</div>';
  html += '</div>';
  return html;
}

/** Terms and Definitions, shown on the About pages and quoted in llms.txt, so the two say the same thing. */
const ABOUT_TERMS = [
  { term: 'Standard Name', def: 'The canonical machine-readable name for a field or lookup value.' },
  { term: 'Definition', def: 'A human-readable description of what an element represents.' },
  {
    term: 'Notes and Guidance',
    def: 'Notes on how an element is used or implemented, shown below its definition when it has them. They are guidance, not the standard: the definition and the element\u2019s constraints are what conform.',
  },
  { term: 'Added in Version', def: 'The Data Dictionary version in which the element was first introduced.' },
  { term: 'BEDES', def: 'Building Energy Data Exchange Specification \u2014 a related standard referenced by some DD elements.' },
  { term: 'Collection', def: 'A set of related records accessible via the Web API (typically maps to a resource).' },
  { term: 'Groups', def: 'Logical groupings of fields within a resource (e.g., Listing, Location, Tax).' },
  {
    term: 'Disallowed Synonym',
    def: `Another name for a standard field. It may not be used as a field at all, even alongside the standard field: use the standard name. ${DISALLOWED_SYNONYMS_EXCEPTION}`,
  },
  {
    term: 'Lookup Value Synonym',
    def: 'Another name for a standard lookup value, listed because it is known to be in use. Lookup value synonyms are not disallowed at this time.',
  },
  {
    term: 'Suggested',
    def: 'A recommendation, not a requirement. Display names, groups, maximum lengths and precisions, property types, payloads and translated names are suggested.',
  },
  { term: 'Lookup Name', def: 'The identifier for a lookup (enumeration) that a field references.' },
];

function aboutTerms() {
  let html = '<div class="dd-about-section">';
  html += '<p>Key terminology used throughout the Data Dictionary.</p>';
  html += '<dl class="dd-def-grid">';

  const terms = ABOUT_TERMS;

  for (const t of terms) {
    html += '<div class="dd-def-item"><dl>';
    html += `<dt>${escapeHtml(t.term)}</dt>`;
    html += `<dd>${escapeHtml(t.def)}</dd>`;
    html += '</dl></div>';
  }
  html += '</dl>';
  html += '</div>';

  // Element Status
  html += '<div class="dd-about-section">';
  html += '<h2>Element Status</h2>';
  html += '<dl class="dd-def-grid">';
  const statuses = [
    { term: 'Active', def: 'The element is part of the current Data Dictionary and may be used in certification.' },
    {
      term: 'Deprecated',
      def: 'The element is scheduled for removal. It is still recognized but should not be used in new implementations.',
    },
    { term: 'Deleted', def: 'The element has been removed from the Data Dictionary.' },
    { term: 'Proposed', def: 'The element is under consideration and has not yet been approved.' },
  ];
  for (const s of statuses) {
    html += '<div class="dd-def-item"><dl>';
    html += `<dt>${escapeHtml(s.term)}</dt>`;
    html += `<dd>${escapeHtml(s.def)}</dd>`;
    html += '</dl></div>';
  }
  html += '</dl>';
  html += '</div>';

  // Lookup Status
  html += '<div class="dd-about-section">';
  html += '<h2>Lookup Status</h2>';
  html += '<dl class="dd-def-grid">';
  const lookupStatuses = [
    { term: 'Open', def: 'Any value is allowed. No standard enumeration is defined.' },
    { term: 'Open with Enumerations', def: 'Standard lookup values are defined but providers may also include additional local values.' },
    { term: 'Locked', def: 'Only the standard lookup values are allowed.' },
  ];
  for (const ls of lookupStatuses) {
    html += '<div class="dd-def-item"><dl>';
    html += `<dt>${escapeHtml(ls.term)}</dt>`;
    html += `<dd>${escapeHtml(ls.def)}</dd>`;
    html += '</dl></div>';
  }
  html += '</dl>';
  html += '</div>';

  // Property Types
  html += '<div class="dd-about-section">';
  html += '<h2>Property Types</h2>';
  html += '<p>The property types a field or lookup value is suggested for. They are not required.</p>';
  html += '<dl class="dd-def-grid">';
  const propTypes = [
    { code: 'RESI', name: 'Residential' },
    { code: 'RLSE', name: 'Residential Lease' },
    { code: 'RINC', name: 'Residential Income' },
    { code: 'LAND', name: 'Land' },
    { code: 'MOBI', name: 'Mobile Home' },
    { code: 'FARM', name: 'Farm' },
    { code: 'COMS', name: 'Commercial Sale' },
    { code: 'COML', name: 'Commercial Lease' },
    { code: 'BUSO', name: 'Business Opportunity' },
  ];
  for (const pt of propTypes) {
    html += '<div class="dd-def-item"><dl>';
    html += `<dt>${escapeHtml(pt.code)}</dt>`;
    html += `<dd>${escapeHtml(pt.name)}</dd>`;
    html += '</dl></div>';
  }
  html += '</dl>';
  html += '</div>';

  // Simple Data Types
  html += '<div class="dd-about-section">';
  html += '<h2>Simple Data Types</h2>';
  html += '<div class="dd-about-section">';
  const dataTypes = [
    { type: 'Boolean', def: 'True or false value.' },
    { type: 'Collection', def: 'A multi-valued field referencing a set of lookup values.' },
    { type: 'Date', def: 'A calendar date without time.' },
    { type: 'Number', def: 'A numeric value (integer or decimal).' },
    { type: 'String', def: 'A sequence of characters with a defined maximum length.' },
    { type: 'String List, Single', def: 'A single value selected from a lookup.' },
    { type: 'String List, Multi', def: 'Multiple values selected from a lookup, represented as a collection.' },
    { type: 'Timestamp', def: 'A date and time value, typically in ISO 8601 format.' },
  ];
  html += '<dl class="dd-def-grid">';
  for (const dt of dataTypes) {
    html += '<div class="dd-def-item"><dl>';
    html += `<dt>${escapeHtml(dt.type)}</dt>`;
    html += `<dd>${escapeHtml(dt.def)}</dd>`;
    html += '</dl></div>';
  }
  html += '</dl>';
  html += '</div></div>';

  return html;
}

function aboutDeprecated(vCfg) {
  let html = '';

  if (vCfg.version === '2.1') {
    html += '<div class="dd-about-section">';
    html += '<h2>Deprecated in DD 2.1</h2>';
    html += '<p>The following unit fields were renamed from plural to singular form. The plural versions are deprecated:</p>';
    html += '<table class="dd-about-table"><thead><tr><th>Deprecated Field</th><th>Replaced By</th></tr></thead><tbody>';
    const renames = [
      ['AirRightsUnits', 'AirRightsUnit'],
      ['AvailableAreaUnits', 'AvailableAreaUnit'],
      ['BuildingAreaUnits', 'BuildingAreaUnit'],
      ['CommercialAreaUnits', 'CommercialAreaUnit'],
      ['FloorAreaRatioUnits', 'FloorAreaRatioUnit'],
      ['HeightUnits', 'HeightUnit'],
      ['LeaseRateUnits', 'LeaseRateUnit'],
      ['MaximumContiguousAreaUnits', 'MaximumContiguousAreaUnit'],
      ['MinimumDivisibleAreaUnits', 'MinimumDivisibleAreaUnit'],
      ['ParkingRatioUnits', 'ParkingRatioUnit'],
      ['PricePerAreaUnits', 'PricePerAreaUnit'],
      ['TotalBuildingAreaUnits', 'TotalBuildingAreaUnit'],
    ];
    for (const [old, newName] of renames) {
      html += `<tr><td><code>${old}</code></td><td><code>${newName}</code></td></tr>`;
    }
    html += '</tbody></table>';
    html += '</div>';
  }

  html += '<div class="dd-about-section">';
  html += '<h2>Deprecated in DD 2.0</h2>';
  html += '<p>The following categories of fields were deprecated in DD 2.0:</p>';
  html += '<h3>Repeating Element Fields</h3>';
  html +=
    '<p>Fields that followed the pattern <code>[Type]1</code>, <code>[Type]2</code>, <code>[Type]3</code> (e.g., <code>Appliances1</code>) were deprecated in favor of collection-typed fields.</p>';
  html += '<h3>KeyNumeric Fields</h3>';
  html += '<p>Fields ending in <code>KeyNumeric</code> were deprecated. Use the standard key fields instead.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Deprecated in DD 1.7</h2>';
  html += '<p>No fields were deprecated in DD 1.7.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Deprecated in DD 1.6</h2>';
  html += '<p>The following fields were removed in DD 1.6:</p>';
  html += '<table class="dd-about-table"><thead><tr><th>Field</th></tr></thead><tbody>';
  const deprecated16 = ['ApprovalStatus', 'Gas', 'Gender', 'Group', 'Groups', 'TaxExemptions', 'Telephone'];
  for (const f of deprecated16) {
    html += `<tr><td>${escapeHtml(f)}</td></tr>`;
  }
  html += '</tbody></table>';
  html += '</div>';

  return html;
}

function aboutResources(vCfg, data) {
  const { version, label } = vCfg;
  const allResources = Object.keys(data.resourceMap).sort();
  // Property first
  const resources = allResources.includes('Property') ? ['Property', ...allResources.filter(r => r !== 'Property')] : allResources;

  let html = '<div class="dd-about-section">';
  html += '<h2>Resource Summary</h2>';
  html += `<p>${escapeHtml(label)} contains ${formatNumber(resources.length)} resource${resources.length !== 1 ? 's' : ''} and ${formatNumber(data.fields.length)} total field${data.fields.length !== 1 ? 's' : ''}.</p>`;
  html += '<table class="dd-about-table"><thead><tr><th>Resource</th><th>Description</th><th>Fields</th></tr></thead><tbody>';
  for (const rn of resources) {
    const fieldCount = data.resourceMap[rn].length;
    const desc = RESOURCE_DESCRIPTIONS[rn] || '';
    html += '<tr>';
    html += `<td><a href="${ddUrl(version, rn)}">${escapeHtml(rn)}</a></td>`;
    html += `<td>${escapeHtml(desc)}</td>`;
    html += `<td>${formatNumber(fieldCount)}</td>`;
    html += '</tr>';
  }
  html += '</tbody></table>';
  html += '</div>';

  return html;
}

function aboutSearchTips() {
  let html = '<div class="dd-about-section">';
  html += '<h2>Using Site Search</h2>';
  html +=
    '<p>Press <kbd>/</kbd> or click the search button in the header to open the search modal. Search works across all Data Dictionary resources, fields and lookup values.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>How Search Works</h2>';
  html +=
    '<p>Search input is normalized to match Data Dictionary naming conventions. Punctuation and special characters are stripped so that terms like <code>ListPrice</code>, <code>list price</code> and <code>list-price</code> all produce the same results.</p>';
  html +=
    '<p>When you enter multiple words, all terms must be present in a page for it to appear in results (implicit AND). Results are ranked by relevance, with page titles weighted highest.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Version Filtering</h2>';
  html +=
    '<p>When search results appear, use the version filter pills at the top to narrow results to a specific Data Dictionary version.</p>';
  html += '</div>';

  return html;
}

function aboutReleaseGuide() {
  let html = '<div class="dd-about-section">';
  html += '<h2>DD 2.0 Release Overview</h2>';
  html +=
    '<p>DD 2.0 is a major release with stricter enforcement of standard field names, types and lookups. It introduces an updated certification framework and a formal process for handling field name variations.</p>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Certification Testing Stages</h2>';
  html += '<p>DD 2.0 certification involves four testing stages:</p>';
  html += '<div class="dd-about-cards">';
  html += '<div class="dd-about-card"><h3>1. Metadata Validation</h3><p>Verify server metadata matches expected schema structure</p></div>';
  html +=
    '<div class="dd-about-card"><h3>2. Variations Report</h3><p>Map local field names to standard names using variation strategies</p></div>';
  html +=
    '<div class="dd-about-card"><h3>3. Sampling &amp; Data Availability</h3><p>Check that advertised fields contain actual data</p></div>';
  html +=
    '<div class="dd-about-card"><h3>4. Schema Validation</h3><p>Confirm field types, lengths and lookups match the standard</p></div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Variation Matching</h2>';
  html += '<p>Five strategies are used to match local field names to Data Dictionary standard names:</p>';
  html += '<ol>';
  html += '<li>Exact match on standard name</li>';
  html += '<li>Case-insensitive match</li>';
  html += '<li>Match on display name or synonym</li>';
  html += '<li>Fuzzy match using edit distance</li>';
  html += '<li>Manual mapping via configuration</li>';
  html += '</ol>';
  html += '</div>';

  html += '<div class="dd-about-section">';
  html += '<h2>Resources</h2>';
  html +=
    '<p>Certification tools are available on <a href="https://github.com/RESOStandards">GitHub</a>. For questions about DD 2.0 certification, contact <a href="mailto:dev@reso.org">dev@reso.org</a>.</p>';
  html += '</div>';

  return html;
}

// ---------------------------------------------------------------------------
// Page Content Generators
// ---------------------------------------------------------------------------

function generateVersionLanding(vCfg, data, allVersions) {
  const { version, label, draft } = vCfg;
  const { resourceMap } = data;
  const resources = Object.keys(resourceMap).sort();

  let html = '<div class="dd-resource-sticky">';
  html += `<div class="dd-page-header"><h1>${escapeHtml(label)}`;
  if (draft) html += ' <span class="badge badge-orange">DRAFT</span>';
  html += `</h1><p class="dd-page-subtitle">RESO Data Dictionary ${escapeHtml(version)} &ndash; ${formatNumber(resources.length)} resource${resources.length !== 1 ? 's' : ''}, ${formatNumber(data.fields.length)} field${data.fields.length !== 1 ? 's' : ''}</p></div>`;

  html += `<div class="dd-toolbar">`;
  html += `<div class="dd-table-filter"><input type="text" id="ddFilterResources" name="filter" placeholder="Filter resources..." aria-label="Filter resources" /><span class="dd-table-filter-count"></span></div>`;
  html += `<div class="dd-sort-controls">
    <span class="dd-sort-label">Sort by</span>
    <button class="dd-sort-pill active" data-sort="name">Name <span class="dd-sort-arrow">&#9650;</span></button>
    <button class="dd-sort-pill" data-sort="fields">Field Count <span class="dd-sort-arrow">&#9650;</span></button>
    <span class="dd-sort-mobile-label"><svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><path d="M5 12a1 1 0 102 0V6.414l1.293 1.293a1 1 0 001.414-1.414l-3-3a1 1 0 00-1.414 0l-3 3a1 1 0 001.414 1.414L5 6.414V12zm10-4a1 1 0 10-2 0v5.586l-1.293-1.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L15 13.586V8z"/></svg></span>
    <select class="dd-sort-select" aria-label="Sort by">
      <option value="name" selected>Name</option>
      <option value="fields">Field Count</option>
    </select>
    <button class="dd-sort-dir-btn" title="Toggle sort direction">&#9650;</button>
  </div>`;
  html += `</div>`;
  html += '</div>'; // close dd-resource-sticky

  html += `<div class="dd-resource-grid" id="ddResourceGrid">`;
  for (const rn of resources) {
    const fieldCount = resourceMap[rn].length;
    const desc = RESOURCE_DESCRIPTIONS[rn];
    html += `<a href="${ddUrl(version, rn)}" class="dd-resource-card" data-name="${escapeHtml(rn)}" data-fields="${fieldCount}">`;
    html += `<h3>${escapeHtml(rn)}</h3>`;
    if (desc) html += `<p class="dd-resource-desc">${escapeHtml(desc)}</p>`;
    html += `<span class="dd-resource-count">${formatNumber(fieldCount)} field${fieldCount !== 1 ? 's' : ''}</span>`;
    html += '</a>';
  }
  html += '</div>';

  const sidebarHtml = generateSidebarHtml(vCfg, data, null);
  const dir = join(OUTPUT_DIR, `DD${version}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), wrapPage(label, version, sidebarHtml, html, allVersions, {
    description: `Browse ${formatNumber(resources.length)} resources and ${formatNumber(data.fields.length)} fields in the RESO Data Dictionary ${version}.`,
  }));
}

function generateResourcePage(vCfg, data, resourceName, usageStats, allVersions, totalProviders) {
  const { version, label } = vCfg;
  const fields = data.resourceMap[resourceName];
  const groupTree = buildGroupTree(fields);
  const resourceStats = usageStats?.[resourceName];

  let html = '<div class="dd-resource-sticky">';
  html += `<div class="dd-condensed-title">${escapeHtml(resourceName)}</div>`;
  html += breadcrumbHtml(version, label, [{ label: resourceName }]);
  const resNorm = resourceName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const resDesc = RESOURCE_DESCRIPTIONS[resourceName];
  html += `<div class="dd-page-header"><h1 data-pagefind-meta="title" data-pagefind-weight="10">${escapeHtml(resourceName)} Resource <button class="dd-copy-btn" data-copy="${escapeHtml(resourceName)}" title="Copy name"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button></h1>`;
  html += `<span class="dd-search-norm" data-pagefind-weight="${searchNameWeight(version)}">${resNorm}</span>`;
  const latestRevised = fields.reduce((latest, f) => {
    if (f.RevisedDate && (!latest || f.RevisedDate > latest)) return f.RevisedDate;
    return latest;
  }, null);
  html += `<p class="dd-page-subtitle" data-pagefind-meta="description">${formatNumber(fields.length)} field${fields.length !== 1 ? 's' : ''}`;
  if (latestRevised) html += ` &middot; Last revised ${escapeHtml(latestRevised)}`;
  html += '</p>';
  if (latestRevised) html += `<span class="dd-search-norm" data-pagefind-meta="date">${escapeHtml(latestRevised)}</span>`;
  html += '</div>';
  if (resDesc)
    html += `<div class="dd-definition-callout"><span class="dd-callout-label">Definition</span><span class="dd-callout-text">${escapeHtml(resDesc)}</span><button class="dd-callout-toggle">... more</button></div>`;

  const hasGroups = Object.keys(groupTree).some(k => !k.startsWith('_'));
  html += `<div class="dd-toolbar">`;
  html += `<div class="dd-table-filter"><input type="text" name="filter" placeholder="Filter fields..." aria-label="Filter fields" /><span class="dd-table-filter-count"></span></div>`;
  html += `<div class="dd-sort-controls">
    <span class="dd-sort-label">Sort by</span>
    <button class="dd-sort-pill active" data-sort="name">Name <span class="dd-sort-arrow">&#9650;</span></button>
    <button class="dd-sort-pill" data-sort="type">Type <span class="dd-sort-arrow">&#9650;</span></button>
    <button class="dd-sort-pill" data-sort="usage">Usage <span class="dd-sort-arrow">&#9650;</span></button>
    <button class="dd-sort-pill" data-sort="added">Date Added <span class="dd-sort-arrow">&#9650;</span></button>
    <button class="dd-sort-pill" data-sort="revised">Revised <span class="dd-sort-arrow">&#9650;</span></button>
    <span class="dd-sort-mobile-label"><svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><path d="M5 12a1 1 0 102 0V6.414l1.293 1.293a1 1 0 001.414-1.414l-3-3a1 1 0 00-1.414 0l-3 3a1 1 0 001.414 1.414L5 6.414V12zm10-4a1 1 0 10-2 0v5.586l-1.293-1.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L15 13.586V8z"/></svg></span>
    <select class="dd-sort-select" aria-label="Sort by">
      <option value="name" selected>Name</option>
      <option value="type">Type</option>
      <option value="usage">Usage</option>
      <option value="added">Date Added</option>
      <option value="revised">Revised</option>
    </select>
    <button class="dd-sort-dir-btn" title="Toggle sort direction">&#9650;</button>
    ${hasGroups ? '<button class="dd-group-toggle active" id="ddGroupToggle" title="Toggle groups"><svg class="dd-group-icon dd-icon-group" viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><rect x="1" y="1" width="14" height="1.5" rx="0.5"/><rect x="1" y="4" width="14" height="1.5" rx="0.5"/><rect x="1" y="9.5" width="14" height="1.5" rx="0.5"/><rect x="1" y="12.5" width="14" height="1.5" rx="0.5"/></svg><svg class="dd-group-icon dd-icon-list" viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><rect x="1" y="1" width="14" height="1.5" rx="0.5"/><rect x="1" y="4.5" width="14" height="1.5" rx="0.5"/><rect x="1" y="8" width="14" height="1.5" rx="0.5"/><rect x="1" y="11.5" width="14" height="1.5" rx="0.5"/></svg><span class="dd-group-label-text">Show Groups</span></button>' : ''}
  </div>`;
  html += '</div>'; // close dd-toolbar
  html += '</div>'; // close dd-resource-sticky

  html += renderGroupedFields(version, resourceName, fields, groupTree, resourceStats, totalProviders);

  const sidebarHtml = generateSidebarHtml(vCfg, data, resourceName, undefined, { anchorGroups: true });
  const dir = join(OUTPUT_DIR, `DD${version}`, resourceName);
  mkdirSync(dir, { recursive: true });
  const ogResDesc = RESOURCE_DESCRIPTIONS[resourceName];
  const resOgDesc = ogResDesc
    ? `${ogResDesc} ${formatNumber(fields.length)} fields in RESO Data Dictionary ${version}.`
    : `${formatNumber(fields.length)} fields in the ${resourceName} resource \u2013 RESO Data Dictionary ${version}.`;
  writeFileSync(join(dir, 'index.html'), wrapPage(`${resourceName} - ${label}`, version, sidebarHtml, html, allVersions, {
    description: resOgDesc,
  }));
}

function renderGroupedFields(version, resourceName, fields, tree, resourceStats, totalProviders) {
  const sections = [];
  collectSections(tree, [], sections);

  const hasGroupedSections = sections.some(s => s.path.length > 0);

  const wrapperClasses = `dd-fields-table-wrapper${hasGroupedSections ? ' dd-grouped' : ''}`;
  let html = `<div class="dd-sticky-col-headers"><table><colgroup><col style="width:22%"><col><col style="width:18%"><col style="width:12%"></colgroup><tr><th>Field</th><th>Definition</th><th>Type</th><th class="dd-col-usage">Usage</th></tr></table></div>`;
  html += `<div class="${wrapperClasses}" data-pagefind-ignore>`;
  if (hasGroupedSections) {
    html += `<div class="dd-mobile-group-indicator" id="ddMobileGroupLabel"></div>`;
  }
  for (const section of sections) {
    const groupId = `group-${section.path.join('-')}`;

    if (section.path.length > 0) {
      const depth = section.path.length;
      const headingContent = section.path
        .map((part, i) => {
          if (i < section.path.length - 1) {
            return `<span class="dd-group-parent">${escapeHtml(part)}</span>`;
          }
          return escapeHtml(part);
        })
        .join(' <span class="dd-group-sep">&rsaquo;</span> ');
      html += `<h2 class="dd-group-heading dd-group-depth-${depth}" id="${escapeHtml(groupId)}">${headingContent} <span class="dd-group-label">Group</span></h2>`;
    } else if (hasGroupedSections) {
      html += `<h2 class="dd-group-heading" id="group-ungrouped">Other Fields</h2>`;
    }

    html += `<table class="dd-fields-table">`;
    html += `<colgroup><col style="width:22%"><col><col style="width:18%"><col style="width:12%"></colgroup>`;
    html += `<thead><tr><th>Field</th><th>Definition</th><th>Type</th><th class="dd-col-usage">Usage</th></tr></thead><tbody>`;

    for (const fieldName of section.fields) {
      const field = fields.find(f => f.StandardName === fieldName);
      if (!field) continue;
      const fieldUrl = ddUrl(version, resourceName, field.StandardName);
      const stats = resourceStats?.[field.StandardName];
      const usageVal = stats?.recipients != null && totalProviders ? stats.recipients / totalProviders : -1;

      html += `<tr data-name="${escapeHtml(field.StandardName)}" data-type="${escapeHtml(field.SimpleDataType || '')}" data-usage="${usageVal}" data-added="${escapeHtml(field.AddedInVersion || '')}" data-revised="${escapeHtml(field.RevisedDate || '')}" data-group="${escapeHtml(section.path.join(' > '))}">`;
      html += `<td><a href="${fieldUrl}" class="dd-field-link">${escapeHtml(field.DisplayName || field.StandardName)}</a>`;
      html += `<div class="dd-field-standard-name">${escapeHtml(field.StandardName)}</div></td>`;
      html += `<td class="dd-field-def">${escapeHtml(truncate(field.Definition, DEFINITION_TRUNCATE_LENGTH))}`;
      if (field.Definition && field.Definition.length > DEFINITION_TRUNCATE_LENGTH) {
        html += ` <a href="${fieldUrl}" class="dd-more-link">more</a>`;
      }
      html += '</td>';
      html += `<td><span class="dd-type-badge">${escapeHtml(field.SimpleDataType)}</span></td>`;
      html += `<td class="dd-col-usage">${usageBadge(stats, totalProviders)}</td>`;
      html += '</tr>';
    }
    html += '</tbody></table>';
  }
  html += '</div>';
  return html;
}

function collectSections(tree, path, sections) {
  const childGroups = Object.keys(tree)
    .filter(k => !k.startsWith('_'))
    .sort();
  const fieldNames = tree._fields || [];
  const ungrouped = tree._ungrouped || [];

  // Add this node's own fields first, then recurse into children
  if (fieldNames.length > 0) {
    sections.push({ path, fields: fieldNames.sort() });
  }

  for (const group of childGroups) {
    collectSections(tree[group], [...path, group], sections);
  }

  if (ungrouped.length > 0 && path.length === 0) {
    sections.push({ path: [], fields: ungrouped.sort() });
  }
}

function generateFieldPage(vCfg, data, resourceName, field, usageStats, allVersions, totalProviders, resourceShare) {
  const { version, label } = vCfg;
  const resourceStats = usageStats?.[resourceName];
  const fieldStats = resourceStats?.[field.StandardName];

  let html = '<div class="dd-detail-sticky">';
  html += breadcrumbHtml(version, label, [
    { label: resourceName, url: ddUrl(version, resourceName) },
    { label: field.DisplayName || field.StandardName },
  ]);

  const fieldNorm = field.StandardName.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  html += `<div class="dd-page-header"><h1 data-pagefind-meta="title" data-pagefind-weight="10">${escapeHtml(field.StandardName)} Field <button class="dd-copy-btn" data-copy="${escapeHtml(field.StandardName)}" title="Copy name"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button></h1>`;
  html += `<span class="dd-search-norm" data-pagefind-weight="${searchNameWeight(version, resourceShare ?? 0)}">${fieldNorm}</span>`;
  html += `<p class="dd-page-subtitle" data-pagefind-meta="description">${escapeHtml(resourceName)} Resource</p>`;
  if (field.Definition)
    html += `<span class="dd-search-norm" data-pagefind-meta="definition">${escapeHtml(truncate(field.Definition, 200))}</span>`;
  if (field.RevisedDate) html += `<span class="dd-search-norm" data-pagefind-meta="date">${escapeHtml(field.RevisedDate)}</span>`;
  html += '</div>';
  html += '</div>';
  if (field.Definition)
    html += `<div class="dd-definition-callout"><span class="dd-callout-label">Definition</span>${escapeHtml(field.Definition)}</div>`;
  html += notesCalloutHtml(
    fieldNotes(resourceName, field),
    fieldLinkFor(version, resourceName, data, field.StandardName),
    `${NOTES_AND_GUIDANCE_LABEL} \u2013 DD ${version} ${resourceName} ${field.StandardName}`,
  );

  // Metadata — two-column grid, indexed so Pagefind can match on field name, definition, etc.
  const leftRows = [
    ['Standard Name', field.StandardName, null, true],
    [suggestedLabel('Display Name'), field.DisplayName, null, true],
    [
      suggestedLabel('Group'),
      (field.Groups || '')
        .split(',')
        .map(g => g.trim())
        .filter(Boolean)
        .join(', '),
    ],
    ['Simple Data Type', field.SimpleDataType],
    [suggestedLabel('Max Length'), field.SugMaxLength],
    [suggestedLabel('Max Precision'), field.SugMaxPrecision],
    [hintedLabel(FIELD_SYNONYMS_LABEL, DISALLOWED_SYNONYMS_HINT), field.Synonyms],
    ['Status', field.ElementStatus, 'ElementStatus'],
    ['BEDES', field.BEDES],
  ];
  const rightRows = [
    ['Lookup Status', field.LookupStatus],
    ['Lookup', field.LookupName, XREF_KEY_LOOKUP_NAME],
    [suggestedLabel('Property Types'), field.PropertyTypes, 'PropertyTypes'],
    [suggestedLabel('Payloads'), field.Payloads, 'Payloads'],
    [suggestedLabel('Spanish Name'), field.SpanishDisplayName],
    [suggestedLabel('French-Canadian Name'), field.FrenchCanadianDisplayName],
    ['Status Change Date', field.StatusChangeDate],
    ['Revised Date', field.RevisedDate],
    ['Added in Version', field.AddedInVersion, 'AddedInVersion'],
    ['Source Resource', field.SourceResource],
  ];

  function renderMetaTable(rows) {
    let t = '<table class="dd-metadata-table">';
    for (const [lbl, value, xrefKey, copyable] of rows) {
      const display = value || '\u2014';
      let rendered;
      if (value && xrefKey === XREF_KEY_LOOKUP_NAME) {
        rendered = `<a href="/DD${version}/lookups/${encodeURIComponent(value)}/" class="dd-field-link">${escapeHtml(value)}</a>`;
      } else if (value && xrefKey) {
        rendered = xrefLinksForField(version, xrefKey, value);
      } else {
        rendered = escapeHtml(display);
      }
      const labelHtml = lbl.includes('<') ? lbl : escapeHtml(lbl);
      const copyBtn =
        copyable && value
          ? ` <button class="dd-copy-btn" data-copy="${escapeHtml(value)}" title="Copy"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>`
          : '';
      t += `<tr><th>${labelHtml}</th><td>${rendered}${copyBtn}</td></tr>`;
    }
    t += '</table>';
    return t;
  }

  html += `<div class="dd-metadata-card"><h2>Details</h2>`;
  html += `<div class="dd-meta-grid">`;
  html += renderMetaTable(leftRows);
  html += renderMetaTable(rightRows);
  html += '</div></div>';

  // Usage
  html += `<div class="dd-metadata-card" data-pagefind-ignore><h2>Usage</h2>${usageHtml(fieldStats, totalProviders)}</div>`;

  // Lookups panel
  if (field.LookupStatus === 'Open' && field.LookupName) {
    html += `<div class="dd-metadata-card dd-no-enums"><h2>Lookups</h2>`;
    html += `<p>This is an open enumeration. Any value is allowed and no standard lookup values are defined. Providers may use local values.</p>`;
    html += `<p>See <a href="/DD${version}/lookups/${encodeURIComponent(field.LookupName)}/">${escapeHtml(field.LookupName)} Lookup</a> for details.</p></div>`;
  } else if (field.LookupStatus?.includes('with Enumerations') && field.LookupName) {
    const lookupValues = data.lookupMap[field.LookupName] || [];
    const lookupStats = fieldStats?.lookups;

    html += `<div class="dd-collapsible">`;
    html += `<button class="dd-collapsible-toggle">Lookups (${formatNumber(lookupValues.length)}) <span class="dd-toggle-icon">+</span></button>`;
    html += `<div class="dd-collapsible-content" data-pagefind-ignore>`;
    html += `<table class="dd-lookups-table"><thead><tr>`;
    html += `<th>Standard Value</th><th>Definition</th><th class="dd-col-usage">Usage</th>`;
    html += '</tr></thead><tbody>';

    for (const lk of lookupValues) {
      const lkUrl = `/DD${version}/lookups/${encodeURIComponent(field.LookupName)}/${encodeURIComponent(lk.StandardLookupValue)}/`;
      const lkStats = lookupStats?.[lk.StandardLookupValue];
      html += '<tr>';
      html += `<td><a href="${lkUrl}">${escapeHtml(lk.StandardLookupValue)}</a></td>`;
      html += `<td class="dd-field-def">${escapeHtml(truncate(lk.Definition, DEFINITION_TRUNCATE_LENGTH))}</td>`;
      html += `<td class="dd-col-usage">${usageBadge(lkStats, totalProviders)}</td>`;
      html += '</tr>';
    }
    html += '</tbody></table></div></div>';
  } else if (field.SimpleDataType?.startsWith('String List')) {
    html += `<div class="dd-metadata-card dd-no-enums"><h2>Lookups</h2>`;
    html += '<p>This is an open enumeration field. No standard lookup values are defined.</p></div>';
  }

  // Expansion panel
  if ((field.SimpleDataType === 'Resource' || field.SimpleDataType === 'Collection') && field.SourceResource) {
    const expandedFields = data.resourceMap[field.SourceResource] || [];
    html += `<div class="dd-collapsible">`;
    html += `<button class="dd-collapsible-toggle">${escapeHtml(field.SourceResource)} Fields (${formatNumber(expandedFields.length)}) <span class="dd-toggle-icon">+</span></button>`;
    html += `<div class="dd-collapsible-content" data-pagefind-ignore>`;
    html += `<table class="dd-fields-table"><thead><tr><th>Field</th><th>Definition</th><th>Type</th></tr></thead><tbody>`;

    for (const ef of expandedFields) {
      const efUrl = ddUrl(version, field.SourceResource, ef.StandardName);
      html += '<tr>';
      html += `<td><a href="${efUrl}" class="dd-field-link">${escapeHtml(ef.DisplayName || ef.StandardName)}</a></td>`;
      html += `<td class="dd-field-def">${escapeHtml(truncate(ef.Definition, DEFINITION_TRUNCATE_LENGTH))}</td>`;
      html += `<td><span class="dd-type-badge">${escapeHtml(ef.SimpleDataType)}</span></td>`;
      html += '</tr>';
    }
    html += '</tbody></table></div></div>';
  }

  const groupPath = (field.Groups || '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean);
  const sidebarHtml = generateSidebarHtml(vCfg, data, resourceName, undefined, {
    activeGroupPath: groupPath.length > 0 ? groupPath : null,
  });
  const dir = join(OUTPUT_DIR, `DD${version}`, resourceName, field.StandardName);
  mkdirSync(dir, { recursive: true });
  const weight = searchAdoptionWeight(fieldStats?.recipients, totalProviders);
  writeFileSync(
    join(dir, 'index.html'),
    wrapPage(`${field.DisplayName || field.StandardName} - ${resourceName}`, version, sidebarHtml, html, allVersions, {
      pagefindWeight: weight,
      description: field.Definition
        ? `${field.Definition.slice(0, 160)}${field.Definition.length > 160 ? '...' : ''}`
        : `${field.DisplayName || field.StandardName} field in the ${resourceName} resource \u2013 RESO Data Dictionary ${version}.`,
    }),
  );
}

// ---------------------------------------------------------------------------
// Shared Lookup Page Generators
// ---------------------------------------------------------------------------

/**
 * Generates all shared lookup pages for a version:
 * - Lookup index: /DD2.0/lookups/
 * - LookupName pages: /DD2.0/lookups/{LookupName}/
 * - Lookup value pages: /DD2.0/lookups/{LookupName}/{Value}/
 */
const generateLookupPages = (vCfg, data, allVersions, usageStats, totalProvidersByResource, lookupUsageIndex) => {
  const { version, label } = vCfg;
  const lookupNames = Object.keys(data.lookupMap).sort();

  // Collect Open enumerations that have no values in the Lookups sheet
  const openLookupNames = new Set();
  for (const fields of Object.values(data.resourceMap)) {
    for (const field of fields) {
      if (field.LookupStatus === 'Open' && field.LookupName && !data.lookupMap[field.LookupName]) {
        openLookupNames.add(field.LookupName);
      }
    }
  }

  const allLookupNames = [...new Set([...lookupNames, ...openLookupNames])].sort();
  const lookupsDir = join(OUTPUT_DIR, `DD${version}`, 'lookups');
  mkdirSync(lookupsDir, { recursive: true });
  let pageCount = 0;

  // --- Lookup Index Page ---
  const sidebarIndex = generateSidebarHtml(vCfg, data, null, null, { activeLookupName: '' });
  let indexHtml = '<div class="dd-resource-sticky">';
  indexHtml += breadcrumbHtml(version, label, [{ label: 'Lookups' }]);
  indexHtml += `<div class="dd-page-header"><h1>Lookups</h1>`;
  indexHtml += `<p class="dd-page-subtitle">${formatNumber(allLookupNames.length)} lookup types</p></div>`;
  indexHtml += '</div>';
  indexHtml += `<div class="dd-resource-grid">`;
  for (const ln of allLookupNames) {
    const values = data.lookupMap[ln] || [];
    const isOpen = openLookupNames.has(ln);
    const usedByFields = lookupUsageIndex[ln] || [];
    indexHtml += `<a href="/DD${version}/lookups/${encodeURIComponent(ln)}/" class="dd-resource-card">`;
    indexHtml += `<h3>${escapeHtml(ln)}</h3>`;
    indexHtml += isOpen
      ? `<p class="dd-resource-card-meta">Open &middot; ${formatNumber(usedByFields.length)} field${usedByFields.length !== 1 ? 's' : ''}</p>`
      : `<p class="dd-resource-card-meta">${formatNumber(values.length)} value${values.length !== 1 ? 's' : ''} &middot; ${formatNumber(usedByFields.length)} field${usedByFields.length !== 1 ? 's' : ''}</p>`;
    indexHtml += '</a>';
  }
  indexHtml += '</div>';
  writeFileSync(join(lookupsDir, 'index.html'), wrapPage(`Lookups - ${label}`, version, sidebarIndex, indexHtml, allVersions));
  pageCount++;

  // --- Per-LookupName Pages ---
  for (const ln of lookupNames) {
    const values = data.lookupMap[ln] || [];
    const usedByFields = lookupUsageIndex[ln] || [];
    const lnDir = join(lookupsDir, ln);
    mkdirSync(lnDir, { recursive: true });

    const sidebarLn = generateSidebarHtml(vCfg, data, null, null, { activeLookupName: ln });

    let lnHtml = '<div class="dd-resource-sticky">';
    lnHtml += `<div class="dd-condensed-title">${escapeHtml(ln)} Lookup</div>`;
    lnHtml += breadcrumbHtml(version, label, [{ label: 'Lookups', url: `/DD${version}/lookups/` }, { label: ln }]);
    lnHtml += `<div class="dd-page-header"><h1>${escapeHtml(ln)} Lookup</h1>`;
    lnHtml += `<p class="dd-page-subtitle">${formatNumber(values.length)} value${values.length !== 1 ? 's' : ''} &middot; Used by ${formatNumber(usedByFields.length)} field${usedByFields.length !== 1 ? 's' : ''}</p></div>`;
    lnHtml += `<div class="dd-table-filter"><input type="text" name="filter" placeholder="Filter values..." aria-label="Filter values" /><span class="dd-table-filter-count"></span></div>`;
    lnHtml += '</div>';

    // Values table
    lnHtml += `<div class="dd-sticky-col-headers"><table><colgroup><col style="width:25%"><col><col style="width:12%"></colgroup><tr><th>Lookup Value</th><th>Definition</th><th>Status</th></tr></table></div>`;
    lnHtml += `<div class="dd-fields-table-wrapper">`;
    lnHtml += `<table class="dd-fields-table dd-lookup-table">`;
    lnHtml += `<colgroup><col style="width:25%"><col><col style="width:12%"></colgroup>`;
    lnHtml += '<thead><tr><th>Lookup Value</th><th>Definition</th><th>Status</th></tr></thead><tbody>';
    for (const lk of values) {
      const valUrl = `/DD${version}/lookups/${encodeURIComponent(ln)}/${encodeURIComponent(lk.StandardLookupValue)}/`;
      lnHtml += '<tr>';
      lnHtml += `<td><a href="${valUrl}" class="dd-field-link">${escapeHtml(lk.StandardLookupValue)}</a>`;
      if (lk.LegacyODataValue && lk.LegacyODataValue !== lk.StandardLookupValue) {
        lnHtml += `<div class="dd-field-standard-name">${escapeHtml(lk.LegacyODataValue)}</div>`;
      }
      lnHtml += '</td>';
      lnHtml += `<td class="dd-field-def">${escapeHtml(truncate(lk.Definition || '', DEFINITION_TRUNCATE_LENGTH))}</td>`;
      lnHtml += `<td><span class="dd-type-badge">${escapeHtml(lk.ElementStatus || '\u2014')}</span></td>`;
      lnHtml += '</tr>';
    }
    lnHtml += '</tbody></table></div>';

    // Used By section
    if (usedByFields.length > 0) {
      lnHtml += `<div class="dd-metadata-card"><h2>Used By</h2>`;
      lnHtml += `<table class="dd-fields-table"><thead><tr>`;
      lnHtml += '<th>Resource</th><th>Field</th><th>Display Name</th><th class="dd-col-usage">Usage</th>';
      lnHtml += '</tr></thead><tbody>';
      for (const { resourceName, fieldName, field } of usedByFields) {
        const fieldUrl = ddUrl(version, resourceName, fieldName);
        const totalProviders = totalProvidersByResource?.[resourceName] || 0;
        const resourceUsage = usageStats?.[resourceName];
        const fieldUsage = resourceUsage?.[fieldName];
        lnHtml += '<tr>';
        lnHtml += `<td><a href="${ddUrl(version, resourceName)}" class="dd-field-link">${escapeHtml(resourceName)}</a></td>`;
        lnHtml += `<td><a href="${fieldUrl}" class="dd-field-link">${escapeHtml(fieldName)}</a></td>`;
        lnHtml += `<td>${escapeHtml(field.DisplayName || fieldName)}</td>`;
        lnHtml += `<td class="dd-col-usage">${usageBadge(fieldUsage, totalProviders)}</td>`;
        lnHtml += '</tr>';
      }
      lnHtml += '</tbody></table></div>';
    }

    writeFileSync(join(lnDir, 'index.html'), wrapPage(`${ln} - Lookups - ${label}`, version, sidebarLn, lnHtml, allVersions));
    pageCount++;

    // --- Per-Value Pages ---
    for (const lk of values) {
      const valDir = join(lnDir, lk.StandardLookupValue);
      mkdirSync(valDir, { recursive: true });

      const sidebarVal = generateSidebarHtml(vCfg, data, null, null, { activeLookupName: ln });
      const lookupDisplay = lk.StandardLookupValue.replace(/([a-z])([A-Z])/g, '$1 $2');
      const lookupNorm = lk.StandardLookupValue.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

      let valHtml = '<div class="dd-detail-sticky">';
      valHtml += breadcrumbHtml(version, label, [
        { label: 'Lookups', url: `/DD${version}/lookups/` },
        { label: ln, url: `/DD${version}/lookups/${encodeURIComponent(ln)}/` },
        { label: lk.StandardLookupValue },
      ]);
      valHtml += `<div class="dd-page-header"><h1 data-pagefind-meta="title" data-pagefind-weight="10">${escapeHtml(lookupDisplay)} <button class="dd-copy-btn" data-copy="${escapeHtml(lk.StandardLookupValue)}" title="Copy value"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button></h1>`;
      valHtml += `<span class="dd-search-norm" data-pagefind-weight="${searchNameWeight(version)}">${lookupNorm}</span>`;
      if (lk.LegacyODataValue && lk.LegacyODataValue !== lk.StandardLookupValue) {
        valHtml += `<p class="dd-page-legacy-value">Legacy OData Value: <code>${escapeHtml(lk.LegacyODataValue)}</code></p>`;
      }
      valHtml += `<p class="dd-page-subtitle" data-pagefind-meta="description">${escapeHtml(ln)} Lookup</p>`;
      if (lk.Definition)
        valHtml += `<span class="dd-search-norm" data-pagefind-meta="definition">${escapeHtml(truncate(lk.Definition, 200))}</span>`;
      if (lk.RevisedDate) valHtml += `<span class="dd-search-norm" data-pagefind-meta="date">${escapeHtml(lk.RevisedDate)}</span>`;
      valHtml += '</div>';
      valHtml += '</div>';
      if (lk.Definition)
        valHtml += `<div class="dd-definition-callout"><span class="dd-callout-label">Definition</span>${escapeHtml(lk.Definition)}</div>`;
      valHtml += notesCalloutHtml(
        lookupValueNotes(ln, lk),
        lookupValueLinkFor(version, ln, data, lk.LegacyODataValue || lk.StandardLookupValue),
        `${NOTES_AND_GUIDANCE_LABEL} \u2013 DD ${version} ${ln} ${lk.StandardLookupValue}`,
      );

      // Metadata — two-column grid
      const lkLeftRows = [
        ['Lookup Name', ln],
        ['Standard Value', lk.StandardLookupValue, null, true],
        ['Legacy OData Value', lk.LegacyODataValue, null, true],
        ['Synonyms', lk.Synonyms],
        ['Status', lk.ElementStatus, 'ElementStatus'],
        ['BEDES', lk.BEDES],
      ];
      const lkRightRows = [
        [suggestedLabel('References'), lk.References, 'PropertyTypes'],
        [suggestedLabel('Spanish Value'), lk.SpanishLookupValue],
        [suggestedLabel('French-Canadian Value'), lk.FrenchCanadianLookupValue],
        ['Status Change Date', lk.StatusChangeDate],
        ['Revised Date', lk.RevisedDate],
        ['Added in Version', lk.AddedInVersion, 'AddedInVersion'],
      ];

      const renderLkMeta = rows => {
        let t = '<table class="dd-metadata-table">';
        for (const [lbl, value, xrefKey, copyable] of rows) {
          const display = value || '\u2014';
          const rendered = value && xrefKey ? xrefLinksForField(version, xrefKey, value) : escapeHtml(display);
          const copyBtn =
            copyable && value
              ? ` <button class="dd-copy-btn" data-copy="${escapeHtml(value)}" title="Copy"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg></button>`
              : '';
          const labelHtml = lbl.includes('<') ? lbl : escapeHtml(lbl);
          t += `<tr><th>${labelHtml}</th><td>${rendered}${copyBtn}</td></tr>`;
        }
        t += '</table>';
        return t;
      };

      valHtml += `<div class="dd-metadata-card"><h2>Details</h2>`;
      valHtml += `<div class="dd-meta-grid">`;
      valHtml += renderLkMeta(lkLeftRows);
      valHtml += renderLkMeta(lkRightRows);
      valHtml += '</div></div>';

      // Used By section — per-field usage
      if (usedByFields.length > 0) {
        valHtml += `<div class="dd-metadata-card" data-pagefind-ignore><h2>Used By</h2>`;
        valHtml += `<table class="dd-fields-table"><thead><tr>`;
        valHtml += `<th>Resource</th><th>Field</th><th class="dd-col-usage">Usage</th>`;
        valHtml += '</tr></thead><tbody>';
        for (const { resourceName, fieldName } of usedByFields) {
          const fieldUrl = ddUrl(version, resourceName, fieldName);
          const totalProviders = totalProvidersByResource?.[resourceName] || 0;
          const resourceUsage = usageStats?.[resourceName];
          const fieldUsage = resourceUsage?.[fieldName];
          const lookupFieldStats = fieldUsage?.lookups?.[lk.StandardLookupValue];
          valHtml += '<tr>';
          valHtml += `<td><a href="${ddUrl(version, resourceName)}" class="dd-field-link">${escapeHtml(resourceName)}</a></td>`;
          valHtml += `<td><a href="${fieldUrl}" class="dd-field-link">${escapeHtml(fieldName)}</a></td>`;
          valHtml += `<td class="dd-col-usage">${usageBadge(lookupFieldStats, totalProviders)}</td>`;
          valHtml += '</tr>';
        }
        valHtml += '</tbody></table></div>';
      }

      writeFileSync(
        join(valDir, 'index.html'),
        wrapPage(`${lk.StandardLookupValue} - ${ln} - ${label}`, version, sidebarVal, valHtml, allVersions),
      );
      pageCount++;
    }
  }

  // --- Open Enumeration Pages (no values in Lookups sheet) ---
  for (const ln of openLookupNames) {
    const usedByFields = lookupUsageIndex[ln] || [];
    const lnDir = join(lookupsDir, ln);
    mkdirSync(lnDir, { recursive: true });

    const sidebarLn = generateSidebarHtml(vCfg, data, null, null, { activeLookupName: ln });

    let lnHtml = '<div class="dd-resource-sticky">';
    lnHtml += `<div class="dd-condensed-title">${escapeHtml(ln)} Lookup</div>`;
    lnHtml += breadcrumbHtml(version, label, [{ label: 'Lookups', url: `/DD${version}/lookups/` }, { label: ln }]);
    lnHtml += `<div class="dd-page-header"><h1>${escapeHtml(ln)} Lookup</h1>`;
    lnHtml += `<p class="dd-page-subtitle">Open &middot; Used by ${formatNumber(usedByFields.length)} field${usedByFields.length !== 1 ? 's' : ''}</p></div>`;
    lnHtml += '</div>';

    lnHtml += `<div class="dd-definition-callout"><span class="dd-callout-label">Open Enumeration</span>`;
    lnHtml += `Any value is allowed. No standard lookup values are defined. Providers may include local values.</div>`;

    // Used By section
    if (usedByFields.length > 0) {
      lnHtml += `<div class="dd-metadata-card"><h2>Used By</h2>`;
      lnHtml += `<table class="dd-fields-table"><thead><tr>`;
      lnHtml += '<th>Resource</th><th>Field</th><th>Display Name</th><th class="dd-col-usage">Usage</th>';
      lnHtml += '</tr></thead><tbody>';
      for (const { resourceName, fieldName, field } of usedByFields) {
        const fieldUrl = ddUrl(version, resourceName, fieldName);
        const totalProviders = totalProvidersByResource?.[resourceName] || 0;
        const resourceUsage = usageStats?.[resourceName];
        const fieldUsage = resourceUsage?.[fieldName];
        lnHtml += '<tr>';
        lnHtml += `<td><a href="${ddUrl(version, resourceName)}" class="dd-field-link">${escapeHtml(resourceName)}</a></td>`;
        lnHtml += `<td><a href="${fieldUrl}" class="dd-field-link">${escapeHtml(fieldName)}</a></td>`;
        lnHtml += `<td>${escapeHtml(field.DisplayName || fieldName)}</td>`;
        lnHtml += `<td class="dd-col-usage">${usageBadge(fieldUsage, totalProviders)}</td>`;
        lnHtml += '</tr>';
      }
      lnHtml += '</tbody></table></div>';
    }

    writeFileSync(join(lnDir, 'index.html'), wrapPage(`${ln} - Lookups - ${label}`, version, sidebarLn, lnHtml, allVersions));
    pageCount++;
  }

  return pageCount;
};

// ---------------------------------------------------------------------------
// Cross-Reference Page Generator
// ---------------------------------------------------------------------------

const XREF_DIMENSIONS = [
  { key: 'Payloads', label: 'Payload', slug: 'payload', split: true, valueSuffix: ' Payload', suggested: true },
  {
    key: 'PropertyTypes',
    label: 'Property Type',
    slug: 'property-type',
    split: true,
    valueSuffix: ' Property Type',
    suggested: true,
  },
  { key: 'ElementStatus', label: 'Element Status', slug: 'status', split: false, valueSuffix: ' Element Status' },
  { key: 'AddedInVersion', label: 'Version Added', slug: 'version-added', split: false, valuePrefix: 'Data Dictionary ' },
];

/** Display label for a cross-reference value. Applies prefix and/or
 *  suffix when present (e.g., "IDX" → "IDX Payload", "1.4" → "Data Dictionary 1.4"). */
const xrefValueLabel = (dim, val) =>
  `${dim.valuePrefix ?? ''}${val}${dim.valueSuffix ?? ''}`;

function buildXrefIndex(fields) {
  const index = {};
  for (const dim of XREF_DIMENSIONS) {
    index[dim.key] = {};
  }

  for (const field of fields) {
    for (const dim of XREF_DIMENSIONS) {
      const raw = field[dim.key];
      if (!raw) continue;
      const values = dim.split
        ? raw
            .split(',')
            .map(v => v.trim())
            .filter(Boolean)
        : [raw.trim()];
      for (const val of values) {
        if (!index[dim.key][val]) index[dim.key][val] = [];
        index[dim.key][val].push(field);
      }
    }
  }
  return index;
}

function xrefUrl(version, slug, value) {
  return `/DD${version}/xref/${slug}/${encodeURIComponent(value)}/`;
}

function xrefLink(version, slug, value) {
  return `<a href="${xrefUrl(version, slug, value)}" class="dd-field-link">${escapeHtml(value)}</a>`;
}

function xrefLinksForField(version, dimKey, rawValue) {
  const dim = XREF_DIMENSIONS.find(d => d.key === dimKey);
  if (!dim || !rawValue) return escapeHtml(rawValue || '');
  const values = dim.split
    ? rawValue
        .split(',')
        .map(v => v.trim())
        .filter(Boolean)
    : [rawValue.trim()];
  return values.map(v => xrefLink(version, dim.slug, v)).join(', ');
}

function generateXrefPages(vCfg, data, allVersions, usageStats, totalProvidersByResource) {
  const { version, label } = vCfg;
  const xrefIndex = buildXrefIndex(data.fields);
  let pageCount = 0;

  // Generate index page listing all dimensions
  let indexHtml = breadcrumbHtml(version, label, [{ label: 'Browse By' }]);
  indexHtml += `<div class="dd-page-header"><h1>Browse By</h1>`;
  indexHtml += `<p class="dd-page-subtitle">Browse fields by attribute</p></div>`;
  indexHtml += `<div class="dd-resource-grid">`;
  for (const dim of XREF_DIMENSIONS) {
    const valueCount = Object.keys(xrefIndex[dim.key]).length;
    if (valueCount === 0) continue;
    indexHtml += `<a href="/DD${version}/xref/${dim.slug}/" class="dd-resource-card">`;
    indexHtml += `<h3>${escapeHtml(dim.label)}</h3>`;
    indexHtml += `<span class="dd-resource-count">${formatNumber(valueCount)} value${valueCount !== 1 ? 's' : ''}</span>`;
    indexHtml += '</a>';
  }
  indexHtml += '</div>';

  const sidebarHtml = generateSidebarHtml(vCfg, data, null, null, { activeBrowseBy: 'index' });
  const xrefDir = join(OUTPUT_DIR, `DD${version}`, 'xref');
  mkdirSync(xrefDir, { recursive: true });
  writeFileSync(join(xrefDir, 'index.html'), wrapPage(`Browse By - ${label}`, version, sidebarHtml, indexHtml, allVersions));
  pageCount++;

  // Generate per-dimension landing pages and per-value pages
  for (const dim of XREF_DIMENSIONS) {
    const values = Object.keys(xrefIndex[dim.key]).sort();
    if (values.length === 0) continue;

    // Dimension landing page
    let dimHtml = breadcrumbHtml(version, label, [{ label: 'Browse By', url: `/DD${version}/xref/` }, { label: dim.label }]);
    dimHtml += `<div class="dd-page-header"><h1>${escapeHtml(dim.label)}</h1>`;
    const dimNote = dim.suggested ? `${SUGGESTED_DIMENSION_PREFIX}, not required &ndash; ` : '';
    dimHtml += `<p class="dd-page-subtitle">${dimNote}${formatNumber(values.length)} value${values.length !== 1 ? 's' : ''}</p></div>`;
    dimHtml += `<div class="dd-resource-grid">`;
    for (const val of values) {
      const fCount = xrefIndex[dim.key][val].length;
      dimHtml += `<a href="${xrefUrl(version, dim.slug, val)}" class="dd-resource-card">`;
      dimHtml += `<h3>${escapeHtml(xrefValueLabel(dim, val))}</h3>`;
      dimHtml += `<span class="dd-resource-count">${formatNumber(fCount)} field${fCount !== 1 ? 's' : ''}</span>`;
      dimHtml += '</a>';
    }
    dimHtml += '</div>';

    const dimSidebar = generateSidebarHtml(vCfg, data, null, null, { activeBrowseBy: dim.slug });
    const dimDir = join(xrefDir, dim.slug);
    mkdirSync(dimDir, { recursive: true });
    writeFileSync(join(dimDir, 'index.html'), wrapPage(`${dim.label} - ${label}`, version, dimSidebar, dimHtml, allVersions));
    pageCount++;

    // Per-value pages
    for (const val of values) {
      const matchingFields = xrefIndex[dim.key][val];
      let valHtml = '<div class="dd-resource-sticky">';
      valHtml += `<div class="dd-condensed-title">${escapeHtml(xrefValueLabel(dim, val))}</div>`;
      valHtml += breadcrumbHtml(version, label, [
        { label: 'Browse By', url: `/DD${version}/xref/` },
        { label: dim.label, url: `/DD${version}/xref/${dim.slug}/` },
        { label: xrefValueLabel(dim, val) },
      ]);
      valHtml += `<div class="dd-page-header"><h1>${escapeHtml(xrefValueLabel(dim, val))}</h1>`;
      const dimLabel = dim.suggested ? `${SUGGESTED_DIMENSION_PREFIX} ${dim.label}` : dim.label;
      valHtml += `<p class="dd-page-subtitle">${escapeHtml(dimLabel)} &ndash; ${formatNumber(matchingFields.length)} field${matchingFields.length !== 1 ? 's' : ''}</p></div>`;
      // Toolbar: filter left, sort right
      valHtml += `<div class="dd-toolbar">`;
      valHtml += `<div class="dd-table-filter"><input type="text" name="filter" placeholder="Filter fields..." aria-label="Filter fields" /><span class="dd-table-filter-count"></span></div>`;
      valHtml += `<div class="dd-sort-controls dd-xref-sort">`;
      valHtml += `<span class="dd-sort-label">Sort by</span>`;
      valHtml += `<button class="dd-sort-pill active" data-sort="name">Name <span class="dd-sort-arrow">&#9650;</span></button>`;
      valHtml += `<button class="dd-sort-pill" data-sort="resource">Resource <span class="dd-sort-arrow">&#9650;</span></button>`;
      valHtml += `<button class="dd-sort-pill" data-sort="type">Type <span class="dd-sort-arrow">&#9650;</span></button>`;
      valHtml += `<button class="dd-sort-pill" data-sort="usage">Usage <span class="dd-sort-arrow">&#9650;</span></button>`;
      valHtml += `<span class="dd-sort-mobile-label"><svg viewBox="0 0 20 20" width="14" height="14" fill="currentColor"><path d="M5 12a1 1 0 102 0V6.414l1.293 1.293a1 1 0 001.414-1.414l-3-3a1 1 0 00-1.414 0l-3 3a1 1 0 001.414 1.414L5 6.414V12zm10-4a1 1 0 10-2 0v5.586l-1.293-1.293a1 1 0 00-1.414 1.414l3 3a1 1 0 001.414 0l3-3a1 1 0 00-1.414-1.414L15 13.586V8z"/></svg></span>`;
      valHtml += `<select class="dd-sort-select" aria-label="Sort by"><option value="name">Name</option><option value="resource">Resource</option><option value="type">Type</option><option value="usage">Usage</option></select>`;
      valHtml += `<button class="dd-sort-dir-btn">&#9650;</button>`;
      valHtml += `</div>`;
      valHtml += `</div>`;

      valHtml += '</div>';

      valHtml += `<div class="dd-sticky-col-headers"><table><colgroup><col style="width:18%"><col style="width:18%"><col><col style="width:12%"><col style="width:7%"></colgroup><tr><th>Resource</th><th>Field</th><th>Definition</th><th>Type</th><th class="dd-col-usage">Usage</th></tr></table></div>`;
      valHtml += `<div class="dd-fields-table-wrapper">`;
      valHtml += `<table class="dd-fields-table dd-xref-table">`;
      valHtml += `<colgroup><col style="width:18%"><col style="width:18%"><col><col style="width:12%"><col style="width:7%"></colgroup>`;
      valHtml += `<thead><tr><th>Resource</th><th>Field</th><th>Definition</th><th>Type</th><th class="dd-col-usage">Usage</th></tr></thead><tbody>`;
      for (const field of matchingFields) {
        const fieldUrl = ddUrl(version, field.ResourceName, field.StandardName);
        const totalProviders = totalProvidersByResource?.[field.ResourceName] || 0;
        const resourceUsage = usageStats?.[field.ResourceName];
        const stats = resourceUsage?.[field.StandardName];
        const usageVal = stats?.recipients != null && totalProviders ? (stats.recipients / totalProviders) : -1;
        valHtml += `<tr data-name="${escapeHtml(field.StandardName)}" data-resource="${escapeHtml(field.ResourceName)}" data-type="${escapeHtml(field.SimpleDataType)}" data-usage="${usageVal.toFixed(4)}">`;
        valHtml += `<td class="dd-xref-resource" title="${escapeHtml(field.ResourceName)}"><a href="${ddUrl(version, field.ResourceName)}" class="dd-field-link">${escapeHtml(field.ResourceName)}</a></td>`;
        valHtml += `<td><a href="${fieldUrl}" class="dd-field-link">${escapeHtml(field.DisplayName || field.StandardName)}</a>`;
        valHtml += `<div class="dd-field-standard-name">${escapeHtml(field.StandardName)}</div></td>`;
        valHtml += `<td class="dd-field-def">${escapeHtml(truncate(field.Definition, 120))}</td>`;
        valHtml += `<td><span class="dd-type-badge">${escapeHtml(field.SimpleDataType)}</span></td>`;
        valHtml += `<td class="dd-col-usage">${usageBadge(stats, totalProviders)}</td>`;
        valHtml += '</tr>';
      }
      valHtml += '</tbody></table></div>';

      const valDir = join(dimDir, val);
      mkdirSync(valDir, { recursive: true });
      writeFileSync(join(valDir, 'index.html'), wrapPage(`${val} - ${dim.label}`, version, dimSidebar, valHtml, allVersions));
      pageCount++;
    }
  }

  return pageCount;
}

// ---------------------------------------------------------------------------
// DD Landing Page — shows all versions as tiles
// ---------------------------------------------------------------------------

function generateDDLandingPage(allData) {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  // Build version tiles
  let tilesHtml = '';
  for (const { vCfg, data } of allData) {
    const { version, label, draft, active, legacy, approved } = vCfg;
    const resourceCount = Object.keys(data.resourceMap).length;
    const fieldCount = data.fields.length;
    const lookupCount = data.lookups.length;

    const statusBadge = draft
      ? '<span class="dd-landing-badge dd-landing-badge-draft">Draft</span>'
      : legacy
        ? '<span class="dd-landing-badge dd-landing-badge-legacy">Legacy</span>'
        : active
          ? '<span class="dd-landing-badge dd-landing-badge-active">Active</span>'
          : '';
    const approvalLine = approved ? `Approved ${escapeHtml(approved)}` : draft ? IN_DEVELOPMENT_LABEL : RATIFIED_NO_DATE_LABEL;

    const specUrl = `https://github.com/RESOStandards/transport/raw/refs/heads/main/references/dd/RESODataDictionary-${version}.xlsx`;
    tilesHtml += `
    <div class="dd-landing-tile-wrap">
      <a href="/DD${version}/" class="dd-landing-tile${draft ? ' dd-landing-tile-draft' : ''}${legacy ? ' dd-landing-tile-legacy' : ''}">
        <div class="dd-landing-tile-header">
          <h2>${escapeHtml(label)}</h2>
          ${statusBadge}
        </div>
        <p class="dd-landing-tile-approved">${approvalLine}</p>
        <div class="dd-landing-tile-stats">
          <div class="dd-landing-stat">
            <span class="dd-landing-stat-number">${formatNumber(resourceCount)}</span>
            <span class="dd-landing-stat-label">Resources</span>
          </div>
          <div class="dd-landing-stat">
            <span class="dd-landing-stat-number">${formatNumber(fieldCount)}</span>
            <span class="dd-landing-stat-label">Fields</span>
          </div>
          <div class="dd-landing-stat">
            <span class="dd-landing-stat-number">${formatNumber(lookupCount)}</span>
            <span class="dd-landing-stat-label">Lookups</span>
          </div>
        </div>
      </a>
      <a href="${specUrl}" class="dd-landing-tile-download" title="Download DD ${escapeHtml(version)} specification (XLSX)" aria-label="Download DD ${escapeHtml(version)} specification spreadsheet">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
      </a>
    </div>`;
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
  <title>RESO Data Dictionary</title>
  <meta name="description" content="RESO Data Dictionary documentation \u2013 browse resources, fields and lookups across all versions.">
  <meta property="og:title" content="RESO Data Dictionary">
  <meta property="og:description" content="Browse resources, fields and lookups across all versions of the RESO Data Dictionary.">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="RESO Data Dictionary">
  <meta property="og:image" content="https://www.reso.org/wp-content/uploads/2020/06/RESO-Logo-Fullname_Horizontal_Blue.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="RESO Data Dictionary">
  <meta name="twitter:description" content="Browse resources, fields and lookups across all versions of the RESO Data Dictionary.">
  <meta name="twitter:image" content="https://www.reso.org/wp-content/uploads/2020/06/RESO-Logo-Fullname_Horizontal_Blue.png">
  <link rel="stylesheet" href="/assets/dd-landing.css">
  <link href="/pagefind/pagefind-ui.css" rel="stylesheet">
  <script>(function(){var t=localStorage.getItem('dd-theme');if(t==='dark'||(t===null&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark');})()</script>
${GTAG_SNIPPET}
</head>
<body>
  <header class="site-header">
    <a href="/" class="header-logo">
      <img src="/assets/reso-logo-white.png" alt="RESO" />
    </a>
    <button class="menu-toggle" id="menuToggle" type="button" aria-label="Toggle menu">
      <svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
    </button>
    <nav class="header-nav" id="headerNav">
      <a href="/">Home</a>
      <a href="https://reso.org">RESO.org</a>
      <button class="theme-toggle" id="themeToggle" type="button" aria-label="Toggle dark mode">
        <svg class="icon-moon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z"/></svg>
        <svg class="icon-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
      </button>
    </nav>
  </header>

  <main class="dd-landing">
    <div class="dd-landing-header">
      <h1>Data Dictionary</h1>
      <p>The RESO Data Dictionary defines standard resources, fields and lookups for the exchange of real estate data.</p>
      <div class="dd-hero-search" id="heroSearch">
        <svg class="dd-hero-search-icon" viewBox="0 0 24 24"><path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
        <input class="dd-hero-search-input" type="text" placeholder="Search fields, resources and lookups..." readonly />
        <kbd class="dd-hero-search-kbd">/</kbd>
      </div>
    </div>

    <div class="dd-landing-grid">
      ${tilesHtml}
    </div>

    <div class="dd-landing-note">
      ${escapeHtml(ACTIVE_VERSION.label)} is the current version for RESO certification. The <a href="${DD_V3_DRAFT_URL}" target="_blank" rel="noopener">${escapeHtml(DD_V3_DRAFT_LABEL)}</a> is in development. Ratified standards are published on the <a href="https://transport.reso.org" target="_blank" rel="noopener">RESO Transport site</a>. Log in to view <a href="https://reso.atlassian.net/wiki/spaces/DD/overview?homepageId=3305046895" target="_blank" rel="noopener">Data Dictionary discussions</a>.
    </div>

    <div class="dd-landing-related">
      <h3>Related Resources</h3>
      <div class="dd-landing-related-grid">
        <a href="https://tools.reso.org" class="dd-landing-related-item">
          <div class="dd-landing-related-icon dd-landing-related-icon-navy">
            <svg viewBox="0 0 24 24"><path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/></svg>
          </div>
          <div class="dd-landing-related-text">
            <h4>RESO Tools</h4>
            <p>Reference server, client SDK, testing and compliance tools</p>
          </div>
        </a>
        <a href="https://certification.reso.org" class="dd-landing-related-item">
          <div class="dd-landing-related-icon dd-landing-related-icon-green">
            <svg viewBox="0 0 24 24"><path d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>
          </div>
          <div class="dd-landing-related-text">
            <h4>Certification Portal</h4>
            <p>View certification results and analytics</p>
          </div>
        </a>
        <a href="https://transport.reso.org" class="dd-landing-related-item">
          <div class="dd-landing-related-icon dd-landing-related-icon-orange">
            <svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9"/></svg>
          </div>
          <div class="dd-landing-related-text">
            <h4>Transport Specifications</h4>
            <p>Official RESO transport specifications and endorsements</p>
          </div>
        </a>
        <a href="https://www.reso.org/data-dictionary/" class="dd-landing-related-item">
          <div class="dd-landing-related-icon dd-landing-related-icon-blue">
            <svg viewBox="0 0 24 24"><path d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
          </div>
          <div class="dd-landing-related-text">
            <h4>About the Data Dictionary</h4>
            <p>Learn about the RESO Data Dictionary program</p>
          </div>
        </a>
      </div>
    </div>
    <div class="dd-landing-acknowledgements">
      <p>The RESO Data Dictionary is a collaborative effort by industry experts who volunteer their time and expertise. <a href="https://www.reso.org/data-dictionary/acknowledgements/" target="_blank" rel="noopener">View contributors</a></p>
    </div>
  </main>

  <!-- Search modal -->
  <div class="search-modal-overlay" id="searchOverlay">
    <div class="search-modal" id="searchModal">
      <div id="search"></div>
      <div class="dd-search-welcome visible" id="ddSearchWelcome">
        <div class="dd-search-welcome-icon">\u{1F50D}</div>
        <p id="ddSearchWelcomeText">Search across all Data Dictionary resources, fields and lookup values.</p>
        <p class="dd-search-hint">Press <kbd>Esc</kbd> to close</p>
      </div>
      <div class="dd-search-empty" id="ddSearchEmpty">No results found. Try a different search term or filter.</div>
    </div>
  </div>
  <template id="searchFiltersTemplate">
    <div class="dd-search-meta">
      <div class="dd-search-filters" id="ddSearchFilters">
        <button class="dd-search-filter-pill active" data-version="">All</button>
        ${allData.map(({ vCfg }) => `<button class="dd-search-filter-pill" data-version="${vCfg.version}">DD ${vCfg.version}</button>`).join('\n        ')}
      </div>
      <div class="dd-search-count" id="ddSearchCount"></div>
    </div>
  </template>

  <footer class="site-footer">
    <p>&copy; ${new Date().getFullYear()} <a href="https://reso.org">Real Estate Standards Organization (RESO)</a>. All rights reserved.</p>
    <p style="margin-top: 0.5rem;">
      <a href="https://github.com/RESOStandards/reso-data-dictionary-documentation">Source</a> &middot;
      <a href="https://www.reso.org/eula/">Terms of Use</a>${DATA_PRIVACY_FOOTER_LINK}
    </p>
  </footer>
${DATA_PRIVACY_DIALOG}

  <script src="/assets/dd-landing.js"></script>
</body>
</html>`;

  writeFileSync(join(OUTPUT_DIR, 'index.html'), html);
  console.log('  Generated DD landing page');
}

// ---------------------------------------------------------------------------
// 404 Page
// ---------------------------------------------------------------------------

function generate404Page() {
  const jokes = [
    { setup: 'This page has been delisted.', punchline: 'Maybe it was never on the market to begin with.' },
    { setup: 'Looks like this listing has expired.', punchline: "The page you're looking for is no longer available." },
    { setup: 'This property is off-market.', punchline: "We couldn't find what you were looking for." },
    { setup: '404: Lot Not Found.', punchline: "Looks like this one's still a vacant lot." },
    { setup: 'Under construction.', punchline: "This page hasn't been built yet. Check back after closing." },
    { setup: 'This page failed inspection.', punchline: "We found some issues... mainly that it doesn't exist." },
    { setup: 'Bad address.', punchline: "Even the best GPS can't find a page that doesn't exist." },
    { setup: 'Zoning violation.', punchline: "This URL isn't zoned for the content you expected." },
    { setup: 'Appraisal came in low.', punchline: "Actually, it came in at zero. This page has no value because it doesn't exist." },
    { setup: 'The seller accepted another offer.', punchline: 'This page went to someone else. Or nowhere at all.' },
    { setup: 'Deed restricted.', punchline: 'Access to this page is restricted... by its nonexistence.' },
    { setup: 'This page is in escrow.', punchline: "Just kidding. It simply doesn't exist." },
  ];

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" href="/favicon.ico" type="image/x-icon">
  <title>RESO Data Dictionary</title>
  <link rel="stylesheet" href="/assets/dd-landing.css">
  <script>(function(){var t=localStorage.getItem('dd-theme');if(t==='dark'||(t===null&&window.matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark');})()</script>
${GTAG_SNIPPET}
  <script>
    // DDWiki redirect — runs in <head> to block rendering until the
    // check completes. For redirect hits the user sees a brief white
    // screen then lands on the right page. For actual 404s the page
    // renders after the check. Body starts hidden via CSS below.
    (function() {
      var path = window.location.pathname.replace(/^\\//, '').replace(/\\/$/, '');
      var search = window.location.search;
      var pageIdMatch = search.match(/[?&]pageId=(\\d+)/) || search.match(/[?&]contentId=(\\d+)/);
      var lookupKey = pageIdMatch ? 'pageId:' + pageIdMatch[1] : path;
      if (path.startsWith('display/DDW') || path.startsWith('pages/') || path.startsWith('plugins/') || pageIdMatch) {
        document.documentElement.setAttribute('data-redirecting', '1');
        fetch('/redirects.json')
          .then(function(r) { return r.ok ? r.json() : null; })
          .then(function(map) {
            if (map && map[lookupKey]) {
              // GA4 custom event: track which ddwiki URLs are still being
              // hit. Informs sunset timing for the nginx redirector.
              // No PII — just source/target paths.
              if (typeof gtag === 'function') {
                // transport_type: 'beacon' uses navigator.sendBeacon so the
                // event survives the immediate navigation that follows.
                gtag('event', 'ddwiki_redirect', {
                  source_key: lookupKey,
                  target_path: map[lookupKey],
                  transport_type: 'beacon'
                });
              }
              window.location.replace(map[lookupKey]);
              return;
            }
            document.documentElement.removeAttribute('data-redirecting');
          })
          .catch(function() {
            document.documentElement.removeAttribute('data-redirecting');
          });
      }
    })();
  </script>
  <style>
    /* Hide the 404 content while the redirect check is in flight.
       The script above sets data-redirecting="1" on <html> before
       any body content renders. If the redirect fires, the user
       never sees this page. If it does not, the attribute is
       removed and the page appears. */
    html[data-redirecting="1"] body { visibility: hidden; }
    .dd-404 {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: calc(100vh - 64px);
      text-align: center;
      padding: 2rem;
    }
    .dd-404-code {
      font-size: 6rem;
      font-weight: 800;
      color: var(--reso-blue);
      line-height: 1;
      margin-bottom: 1rem;
      letter-spacing: -0.05em;
    }
    .dd-404-setup {
      font-size: 1.5rem;
      font-weight: 700;
      color: var(--reso-gray-800);
      margin-bottom: 0.5rem;
    }
    .dd-404-punchline {
      font-size: 1rem;
      color: var(--reso-gray-500);
      margin-bottom: 2rem;
      max-width: 400px;
    }
    .dd-404-link {
      display: inline-block;
      padding: 0.625rem 1.5rem;
      background: var(--reso-blue);
      color: white;
      text-decoration: none;
      border-radius: 0.375rem;
      font-weight: 600;
      font-size: 0.875rem;
      transition: background 0.15s;
    }
    .dd-404-link:hover { background: var(--reso-navy); }
    .dd-404-refresh {
      margin-top: 1rem;
      background: none;
      border: none;
      color: var(--reso-gray-400);
      font-size: 0.75rem;
      cursor: pointer;
      text-decoration: underline;
    }
    .dd-404-refresh:hover { color: var(--reso-blue); }
  </style>
</head>
<body>
  <header class="site-header">
    <a href="/" class="header-logo">
      <img src="/assets/reso-logo-white.png" alt="RESO" />
    </a>
    <button class="menu-toggle" id="menuToggle" type="button" aria-label="Toggle menu">
      <svg viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
    </button>
    <nav class="header-nav" id="headerNav">
      <a href="/">Home</a>
      <a href="https://reso.org">RESO.org</a>
      <button class="theme-toggle" id="themeToggle" type="button" aria-label="Toggle dark mode">
        <svg class="icon-moon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1111.21 3a7 7 0 009.79 9.79z"/></svg>
        <svg class="icon-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
      </button>
    </nav>
  </header>
  <div class="dd-404">
    <div class="dd-404-code">404</div>
    <div class="dd-404-setup" id="dd404Setup"></div>
    <div class="dd-404-punchline" id="dd404Punchline"></div>
    <a href="/" class="dd-404-link">Back to Data Dictionary</a>
    <button class="dd-404-refresh" onclick="showJoke()">Tell me another one</button>
  </div>
  <script>
    var jokes = ${JSON.stringify(jokes)};
    var lastIndex = -1;
    function showJoke() {
      var idx;
      do { idx = Math.floor(Math.random() * jokes.length); } while (idx === lastIndex && jokes.length > 1);
      lastIndex = idx;
      document.getElementById('dd404Setup').textContent = jokes[idx].setup;
      document.getElementById('dd404Punchline').textContent = jokes[idx].punchline;
    }
    showJoke();
    document.getElementById('themeToggle').addEventListener('click', function() {
      var isDark = document.documentElement.classList.toggle('dark');
      localStorage.setItem('dd-theme', isDark ? 'dark' : 'light');
    });
    document.getElementById('menuToggle').addEventListener('click', function() {
      document.getElementById('headerNav').classList.toggle('open');
    });
  </script>
</body>
</html>`;

  writeFileSync(join(OUTPUT_DIR, '404.html'), html);
  console.log('  Generated 404 page');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Files for crawlers and AI assistants: robots.txt, sitemap.xml and llms.txt
// ---------------------------------------------------------------------------

/** The site's public address, for the absolute URLs a sitemap and llms.txt need. */
const SITE_ORIGIN = 'https://dd.reso.org';
/** RESO's Terms of Use, the End User License Agreement every page footer links to. */
const TERMS_OF_USE_URL = 'https://www.reso.org/eula/';
/** The machine-readable reference for each version, generated on transport from the same sheets. */
const referenceJsonUrl = version => `https://github.com/RESOStandards/transport/blob/main/references/dd/json/dd-${version}.json`;
const referenceSheetUrl = version =>
  `https://github.com/RESOStandards/transport/raw/refs/heads/main/references/dd/RESODataDictionary-${version}.xlsx`;

/** Every generated page, as the URL the site itself links to: each folder name encoded on its own. */
function generatedPageUrls() {
  const walk = (dir, parts) =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      if (entry.isDirectory()) return walk(join(dir, entry.name), [...parts, entry.name]);
      return entry.name === 'index.html' ? [`/${parts.map(p => `${encodeURIComponent(p)}/`).join('')}`] : [];
    });
  return walk(OUTPUT_DIR, []).sort();
}

const xmlEscape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A term's definition from Terms and Definitions, so llms.txt says what the site says. */
const aboutTerm = name => {
  const found = ABOUT_TERMS.find(t => t.term === name);
  if (!found) throw new Error(`llms.txt quotes the term "${name}", which Terms and Definitions no longer has.`);
  return found.def;
};

function writeCrawlerFiles() {
  const urls = generatedPageUrls();
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(u => `  <url><loc>${xmlEscape(SITE_ORIGIN + u)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
  writeFileSync(join(OUTPUT_DIR, 'sitemap.xml'), sitemap);

  // Nothing is blocked: assistants that read the source answer questions about the standard more accurately.
  const robots = [
    '# RESO Data Dictionary documentation. Every crawler is welcome, AI assistants included.',
    `# Use of the Data Dictionary and this site is subject to the RESO Terms of Use: ${TERMS_OF_USE_URL}`,
    `# A guide for AI assistants: ${SITE_ORIGIN}/llms.txt`,
    'User-agent: *',
    'Allow: /',
    '',
    `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
  writeFileSync(join(OUTPUT_DIR, 'robots.txt'), robots);

  const versionLine = v =>
    `- [${v.label}](${SITE_ORIGIN}/DD${v.version}/): ${v.active ? 'the current version for RESO certification, ' : ''}approved ${v.approved}${v.legacy ? ' (legacy)' : ''}`;
  const llms = [
    '# RESO Data Dictionary',
    '',
    `> The RESO Data Dictionary defines standard resources, fields and lookups for the exchange of real estate data. ${ACTIVE_VERSION.label} is the current version for RESO certification.`,
    '',
    'This site documents every version of the Data Dictionary, one page per resource, field, lookup and lookup value. Ratified standards are published on the RESO Transport site, https://transport.reso.org.',
    '',
    `Terms of Use: the RESO End User License Agreement, ${TERMS_OF_USE_URL}. Use of the Data Dictionary and this documentation is subject to it.`,
    '',
    '## Versions',
    '',
    ...[...VERSIONS].reverse().map(versionLine),
    '',
    '## Page Addresses',
    '',
    'Each element has one address. Each path segment is URL-encoded, so the lookup value Public Sewer is Public%20Sewer.',
    '',
    `- Resource: ${SITE_ORIGIN}/DD{version}/{ResourceName}/`,
    `- Field: ${SITE_ORIGIN}/DD{version}/{ResourceName}/{FieldName}/`,
    `- Lookup: ${SITE_ORIGIN}/DD{version}/lookups/{LookupName}/`,
    `- Lookup value: ${SITE_ORIGIN}/DD{version}/lookups/{LookupName}/{LookupValue}/`,
    '',
    '## Reading a Page',
    '',
    `- Definition: ${aboutTerm('Definition')}`,
    `- Notes and Guidance: ${aboutTerm('Notes and Guidance')}`,
    `- Suggested: ${aboutTerm('Suggested')}`,
    `- Disallowed Synonym: ${aboutTerm('Disallowed Synonym')}`,
    `- Lookup Value Synonym: ${aboutTerm('Lookup Value Synonym')}`,
    '- Usage: how many markets and providers send an element, drawn from the RESO Industry Aggregates.',
    '',
    '## Machine-Readable Reference',
    '',
    ...[...VERSIONS].reverse().flatMap(v => [
      `- [${v.label} reference JSON](${referenceJsonUrl(v.version)})`,
      `- [${v.label} spreadsheet](${referenceSheetUrl(v.version)})`,
    ]),
    '',
    '## Optional',
    '',
    `- [Infographics](${SITE_ORIGIN}/DD${ACTIVE_VERSION.version}/infographics/): how the industry uses the Data Dictionary, drawn from the Industry Aggregates`,
    `- [Terms and Definitions](${SITE_ORIGIN}/DD${ACTIVE_VERSION.version}/about/terms/)`,
    `- [Sitemap](${SITE_ORIGIN}/sitemap.xml): every page on this site`,
    `- Questions and suggestions about this documentation: ${DD_DOCS_FEEDBACK_EMAIL}`,
    '',
  ].join('\n');
  writeFileSync(join(OUTPUT_DIR, 'llms.txt'), llms);

  console.log(`  Wrote robots.txt, llms.txt and sitemap.xml (${formatNumber(urls.length)} pages)`);
}

async function main() {
  console.log('RESO Data Dictionary Documentation Generator');
  console.log('============================================\n');

  if (existsSync(OUTPUT_DIR)) {
    rmSync(OUTPUT_DIR, { recursive: true });
  }
  copyInfographics();

  // Load all versions first (for version selector)
  const allData = [];
  for (const vCfg of VERSIONS) {
    console.log(`Loading ${vCfg.label}...`);
    const data = loadVersion(vCfg.version);
    console.log(`  ${Object.keys(data.resourceMap).length} resources, ${data.fields.length} fields, ${data.lookups.length} lookups`);
    allData.push({ vCfg, data });
  }

  // Fetch usage stats once (version-agnostic, covers all resources/fields/lookups)
  let usageStats = null;
  const totalProvidersByResource = {};
  try {
    usageStats = await fetchUsageStats(allData);
  } catch (err) {
    console.warn('Error fetching usage stats:', err.message);
  }

  // TODO: Remove this local calculation once the aggs service exposes totalProviders directly.
  // Derive total providers globally: find the max recipients across ALL resources/fields.
  // This gives the true total number of organizations reporting data.
  let globalTotalProviders = 0;
  if (usageStats) {
    for (const [, resource] of Object.entries(usageStats)) {
      for (const [key, stats] of Object.entries(resource)) {
        if (key === 'lookups' || !stats?.recipients) continue;
        if (stats.recipients > globalTotalProviders) {
          globalTotalProviders = stats.recipients;
        }
      }
    }
    if (globalTotalProviders > 0) {
      for (const resourceName of Object.keys(usageStats)) {
        totalProvidersByResource[resourceName] = globalTotalProviders;
      }
    }
  }

  const searchOrder = {
    currentVersion: SEARCH_CURRENT_VERSION,
    resourceShares: resourceUsageShares(usageStats, globalTotalProviders),
  };

  for (const { vCfg, data } of allData) {
    console.log(`\nGenerating ${vCfg.label}...`);

    generateVersionLanding(vCfg, data, VERSIONS);

    let pageCount = 1;
    for (const [resourceName, fields] of Object.entries(data.resourceMap)) {
      const totalProviders = totalProvidersByResource[resourceName] || 0;
      generateResourcePage(vCfg, data, resourceName, usageStats, VERSIONS, totalProviders);
      pageCount++;

      for (const field of fields) {
        generateFieldPage(vCfg, data, resourceName, field, usageStats, VERSIONS, totalProviders, searchOrder.resourceShares[resourceName]);
        pageCount++;
      }
    }

    const lookupUsageIndex = buildLookupUsageIndex(data);
    const sharedLookupCount = generateLookupPages(vCfg, data, VERSIONS, usageStats, totalProvidersByResource, lookupUsageIndex);
    pageCount += sharedLookupCount;

    const aboutCount = generateAboutPages(vCfg, data, VERSIONS);
    generateInfographicsPages(vCfg, data, VERSIONS);
    pageCount += aboutCount;

    const xrefCount = generateXrefPages(vCfg, data, VERSIONS, usageStats, totalProvidersByResource);
    pageCount += xrefCount;

    console.log(`  Generated ${pageCount} pages (${aboutCount} about, ${sharedLookupCount} lookup, ${xrefCount} browse-by)`);
  }

  // Generate DD landing page
  generateDDLandingPage(allData);

  // Generate 404 page
  generate404Page();

  // Write shared assets
  const assetsDir = join(OUTPUT_DIR, 'assets');
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(assetsDir, 'dd.css'), getPageCSS());
  writeFileSync(join(assetsDir, 'dd.js'), getPageJS(searchOrder));
  writeFileSync(join(assetsDir, 'dd-landing.css'), getLandingCSS());
  writeFileSync(join(assetsDir, 'dd-landing.js'), getLandingJS(searchOrder));
  console.log('  Written shared assets to dd-output/assets/');

  writeCrawlerFiles();

  console.log('\nDone!');
}

main().catch(err => {
  console.error('Generator failed:', err);
  process.exit(1);
});
