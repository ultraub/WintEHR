/**
 * Columns for the Query Studio results table.
 *
 * The table used to open on id, resourceType and lastUpdated, which say
 * nothing the query did not already say. Each resource type now opens on
 * the fields a reader wants (an Observation's code, value and date), and
 * every cell goes through the shared display formatters.
 */
import { format, parseISO, isValid } from 'date-fns';
import { formatPersonName, formatQuantity, formatLabName } from '../../../../utils/clinicalDisplay';

export const GENERIC_COLUMNS = ['id', 'resourceType', 'lastUpdated'];

// First five are the defaults; the rest are offered in the column picker.
const COLUMNS_BY_TYPE = {
  Observation: ['code', 'value', 'effective', 'subject', 'status', 'category', 'encounter'],
  Condition: ['code', 'clinicalStatus', 'onset', 'subject', 'recordedDate', 'category', 'encounter'],
  Patient: ['name', 'birthDate', 'gender', 'identifier', 'id'],
  Encounter: ['type', 'class', 'period', 'subject', 'status'],
  MedicationRequest: ['medication', 'authoredOn', 'subject', 'status', 'intent', 'requester'],
  MedicationAdministration: ['medication', 'effective', 'subject', 'status'],
  MedicationDispense: ['medication', 'whenHandedOver', 'subject', 'status'],
  Procedure: ['code', 'performed', 'subject', 'status', 'encounter'],
  DiagnosticReport: ['code', 'effective', 'subject', 'status', 'category'],
  AllergyIntolerance: ['code', 'clinicalStatus', 'criticality', 'subject', 'recordedDate'],
  Immunization: ['vaccineCode', 'occurrence', 'subject', 'status'],
  CarePlan: ['title', 'category', 'period', 'subject', 'status'],
  DocumentReference: ['type', 'date', 'subject', 'status', 'author'],
  ServiceRequest: ['code', 'authoredOn', 'subject', 'status', 'intent'],
  Practitioner: ['name', 'gender', 'identifier', 'id'],
  Organization: ['name', 'type', 'id'],
  Location: ['name', 'type', 'status', 'id'],
};

const LABELS = {
  id: 'Id', resourceType: 'Type', lastUpdated: 'Last updated',
  code: 'Code', value: 'Value', effective: 'Effective', subject: 'Patient',
  status: 'Status', category: 'Category', encounter: 'Encounter',
  clinicalStatus: 'Clinical status', onset: 'Onset', recordedDate: 'Recorded',
  name: 'Name', birthDate: 'Birth date', gender: 'Sex', identifier: 'Identifier',
  type: 'Type', class: 'Class', period: 'Period', medication: 'Medication',
  authoredOn: 'Authored', intent: 'Intent', requester: 'Requester',
  whenHandedOver: 'Handed over', performed: 'Performed', criticality: 'Criticality',
  vaccineCode: 'Vaccine', occurrence: 'Given', title: 'Title', date: 'Date',
  author: 'Author',
};

export const columnLabel = (field) =>
  LABELS[field] || field.charAt(0).toUpperCase() + field.slice(1);

/** Columns a result set can show: the type's list, then the generic ones. */
export const availableColumnsFor = (resources = []) => {
  const type = resources[0]?.resourceType;
  const typed = COLUMNS_BY_TYPE[type] || [];
  return [...new Set([...typed, ...GENERIC_COLUMNS])];
};

/** The columns the table opens on for a result set. */
export const defaultColumnsFor = (resources = []) => {
  const type = resources[0]?.resourceType;
  const typed = COLUMNS_BY_TYPE[type];
  if (typed) return typed.slice(0, 5);
  // Unknown type: id plus whichever common fields the first resource has.
  const sample = resources[0] || {};
  const found = ['status', 'code', 'name', 'subject', 'date', 'lastUpdated']
    .filter((f) => f === 'lastUpdated' ? sample.meta?.lastUpdated : sample[f] !== undefined);
  return ['id', ...found].slice(0, 5);
};

/** Fields whose values are identifiers and read best in the monospace face. */
export const isMonospaceColumn = (field) => field === 'id' || field === 'identifier';

const DATE_COLUMNS = new Set([
  'effective', 'onset', 'performed', 'occurrence', 'recordedDate', 'authoredOn',
  'whenHandedOver', 'date', 'birthDate', 'lastUpdated', 'period',
]);
const BARE_REFERENCE = /^[A-Z][A-Za-z]+\/\S+$/;

/**
 * How a cell lays out its text: 'mono' (one line, monospace, copyable:
 * ids and bare references such as Patient/abc), 'nowrap' (dates), or
 * 'wrap' (everything else).
 */
export const cellLayout = (field, text) => {
  if (isMonospaceColumn(field) || BARE_REFERENCE.test(text || '')) return 'mono';
  if (DATE_COLUMNS.has(field)) return 'nowrap';
  return 'wrap';
};

/* ------------------------------------------------------------ cell values */

const DATE_ONLY = /^\d{4}(-\d{2}(-\d{2})?)?$/;

export const formatFhirDate = (value) => {
  if (!value || typeof value !== 'string') return '';
  if (DATE_ONLY.test(value)) {
    if (value.length === 4) return value;
    const d = parseISO(value);
    return isValid(d) ? format(d, value.length === 7 ? 'MMM yyyy' : 'MMM d, yyyy') : value;
  }
  const d = parseISO(value);
  return isValid(d) ? format(d, 'MMM d, yyyy HH:mm') : value;
};

const formatPeriod = (period) => {
  if (!period) return '';
  const start = formatFhirDate(period.start);
  const end = formatFhirDate(period.end);
  if (start && end) return `${start} – ${end}`;
  return start || (end ? `until ${end}` : '');
};

const formatCodeable = (cc, { lab = false } = {}) => {
  if (!cc) return '';
  const list = Array.isArray(cc) ? cc : [cc];
  const text = list
    .map((c) => c?.text || c?.coding?.find((x) => x.display)?.display || c?.coding?.[0]?.code || '')
    .filter(Boolean);
  const joined = text.join(', ');
  return lab ? formatLabName(joined) || joined : joined;
};

const formatReference = (ref) => {
  if (!ref) return '';
  if (Array.isArray(ref)) return ref.map(formatReference).filter(Boolean).join(', ');
  return ref.display || ref.reference || '';
};

const formatValue = (r) => {
  if (r.valueQuantity) return formatQuantity(r.valueQuantity);
  if (r.valueCodeableConcept) return formatCodeable(r.valueCodeableConcept);
  if (r.valueString !== undefined) return String(r.valueString);
  if (r.valueBoolean !== undefined) return r.valueBoolean ? 'Yes' : 'No';
  if (r.valueInteger !== undefined) return String(r.valueInteger);
  if (r.valueDateTime) return formatFhirDate(r.valueDateTime);
  if (Array.isArray(r.component) && r.component.length) {
    return r.component
      .slice(0, 3)
      .map((c) => `${formatCodeable(c.code, { lab: true })}: ${formatValue(c)}`)
      .join(' · ');
  }
  return '';
};

const choice = (r, base) =>
  r[`${base}DateTime`] ?? r[`${base}Date`] ?? (r[`${base}Period`] ? formatPeriod(r[`${base}Period`]) : undefined)
    ?? (r[`${base}String`] ?? undefined);

const asText = (v) => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(', ');
  if (v.coding || v.text) return formatCodeable(v);
  if (v.reference || v.display) return formatReference(v);
  if (v.value !== undefined && (v.unit || v.code)) return formatQuantity(v);
  if (v.start || v.end) return formatPeriod(v);
  return JSON.stringify(v);
};

/** The text a cell shows for a field. Empty string when the field is absent. */
export const cellValue = (r, field) => {
  if (!r) return '';
  switch (field) {
    case 'id': return r.id || '';
    case 'resourceType': return r.resourceType || '';
    case 'lastUpdated': return formatFhirDate(r.meta?.lastUpdated);
    case 'code': return formatCodeable(r.code, { lab: r.resourceType === 'Observation' || r.resourceType === 'DiagnosticReport' });
    case 'vaccineCode': return formatCodeable(r.vaccineCode);
    case 'type': return formatCodeable(r.type);
    case 'category': return formatCodeable(r.category);
    case 'class': return r.class?.display || r.class?.code || '';
    case 'clinicalStatus': return formatCodeable(r.clinicalStatus);
    case 'value': return formatValue(r);
    case 'effective': { const v = choice(r, 'effective'); return typeof v === 'string' && !v.includes('–') ? formatFhirDate(v) : (v || ''); }
    case 'onset': { const v = choice(r, 'onset'); return typeof v === 'string' && !v.includes('–') ? formatFhirDate(v) : (v || ''); }
    case 'performed': { const v = choice(r, 'performed'); return typeof v === 'string' && !v.includes('–') ? formatFhirDate(v) : (v || ''); }
    case 'occurrence': { const v = choice(r, 'occurrence'); return typeof v === 'string' && !v.includes('–') ? formatFhirDate(v) : (v || ''); }
    case 'recordedDate': return formatFhirDate(r.recordedDate);
    case 'authoredOn': return formatFhirDate(r.authoredOn);
    case 'whenHandedOver': return formatFhirDate(r.whenHandedOver);
    case 'date': return formatFhirDate(r.date);
    case 'birthDate': return formatFhirDate(r.birthDate);
    case 'period': return formatPeriod(r.period);
    case 'subject': return formatReference(r.subject || r.patient);
    case 'encounter': return formatReference(r.encounter || r.context);
    case 'requester': return formatReference(r.requester);
    case 'author': return formatReference(r.author);
    case 'medication': return formatCodeable(r.medicationCodeableConcept) || formatReference(r.medicationReference);
    case 'name': return r.name ? formatPersonName(r) || formatPersonName(r.name) || asText(r.name) : '';
    case 'identifier': return (r.identifier || []).map((i) => i.value).filter(Boolean).join(', ');
    default: return asText(r[field]);
  }
};

/* ------------------------------------------------------------ paging */

export const formatCount = (n) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : '';

/**
 * Where a page sits in its search, read off HAPI's self link
 * (`_getpagesoffset` and `_count`). Rows are 1-based.
 */
export const pageInfo = (results) => {
  if (!results) return null;
  const rows = results.resources?.length ?? results.bundle?.entry?.length ?? 0;
  const total = typeof results.total === 'number' ? results.total : null;
  const self = (results.bundle?.link || []).find((l) => l.relation === 'self')?.url || '';
  let offset = 0;
  let count = rows;
  try {
    const params = new URL(self, 'http://x').searchParams;
    if (params.has('_getpagesoffset')) offset = parseInt(params.get('_getpagesoffset'), 10) || 0;
    if (params.has('_count')) count = parseInt(params.get('_count'), 10) || rows;
  } catch { /* a relative or malformed link: first page */ }
  const from = rows ? offset + 1 : 0;
  const to = offset + rows;
  const page = count ? Math.floor(offset / count) + 1 : 1;
  const pages = total !== null && count ? Math.max(1, Math.ceil(total / count)) : null;
  return { rows, total, from, to, page, pages };
};
