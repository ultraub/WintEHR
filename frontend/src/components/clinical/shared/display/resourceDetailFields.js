/**
 * resourceDetailFields — what a read-only detail view shows for a resource.
 *
 * `describeResource(resource)` turns one FHIR resource into a title, a
 * status and a list of sections of label/value rows, so ResourceDetailDialog
 * can draw any of the Chart Review types (and the Pharmacy tab's orders) the
 * same way. Rows with nothing to say are dropped, so a sparse Synthea
 * resource gives a short view rather than a wall of "Unknown".
 *
 * Pure: no React, no fetches. The resource's own references are shown by
 * display name when it carries one and by reference otherwise.
 */
import { formatClinicalDate } from '../../../../core/fhir/utils/dateFormatUtils';
import { getMedicationName, getMedicationDosageDisplay } from '../../../../core/fhir/utils/medicationDisplayUtils';
import { cleanNamePart, formatPersonName } from '../../../../utils/clinicalDisplay';

const SYSTEM_LABELS = [
  ['snomed', 'SNOMED'],
  ['rxnorm', 'RxNorm'],
  ['loinc', 'LOINC'],
  ['cvx', 'CVX'],
  ['icd-10', 'ICD-10'],
  ['icd-9', 'ICD-9'],
  ['cpt', 'CPT'],
  ['ndc', 'NDC'],
];

/** US Core care-plan categories carry no display in Synthea data. */
const CARE_PLAN_CATEGORY_LABELS = {
  'assess-plan': 'Assessment and plan of treatment',
};

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, ' ') : s);

/** The human text of a CodeableConcept. */
export const conceptText = (cc) =>
  cc?.text || cc?.coding?.find((c) => c.display)?.display || cc?.coding?.[0]?.code || null;

/** "SNOMED 1234" for a CodeableConcept's first coding. */
export const conceptCode = (cc) => {
  const coding = cc?.coding?.[0];
  if (!coding?.code) return null;
  const system = (coding.system || '').toLowerCase();
  const label = SYSTEM_LABELS.find(([needle]) => system.includes(needle))?.[1];
  return label ? `${label} ${coding.code}` : coding.code;
};

const refText = (ref) => (ref ? cleanNamePart(ref.display) || ref.display || ref.reference || null : null);
const refList = (refs) => (refs || []).map(refText).filter(Boolean).join(', ') || null;
const date = (d) => (d ? formatClinicalDate(d) : null);
const dateTime = (d) => (d ? formatClinicalDate(d, 'withTime') : null);
const period = (p) => (p?.start || p?.end ? `${date(p.start) || '?'} – ${p.end ? date(p.end) : 'ongoing'}` : null);
const quantity = (q) => (q?.value != null ? `${q.value}${q.unit ? ` ${q.unit}` : ''}` : null);
const notes = (r) => (r.note || []).map((n) => n.text).filter(Boolean);

const rows = (pairs) => pairs.filter(([, value]) => value != null && value !== '').map(([label, value]) => ({ label, value }));
const section = (heading, pairs) => {
  const r = rows(pairs);
  return r.length ? { heading, rows: r } : null;
};
const noteSection = (r) => (notes(r).length ? { heading: 'Notes', rows: notes(r).map((text, i) => ({ label: notes(r).length > 1 ? `Note ${i + 1}` : 'Note', value: text })) } : null);
const compact = (sections) => sections.filter(Boolean);

/** The label a care plan goes by: its title, else the clinical category Synthea puts second, else the US Core category spelled out. */
export const carePlanLabel = (plan) => {
  if (plan?.title) return plan.title;
  const categories = plan?.category || [];
  const named = categories
    .map((c) => c.text || c.coding?.find((k) => k.display && !CARE_PLAN_CATEGORY_LABELS[k.code])?.display)
    .find(Boolean);
  if (named) return named;
  const coded = categories.map((c) => c.coding?.map((k) => CARE_PLAN_CATEGORY_LABELS[k.code]).find(Boolean)).find(Boolean);
  return coded || 'Care plan';
};

/** The text of a base64 text attachment, decoded as UTF-8; null for anything else. */
export const decodeAttachmentText = (attachment) => {
  if (!attachment?.data) return null;
  const type = (attachment.contentType || 'text/plain').toLowerCase();
  if (!type.startsWith('text/')) return null;
  try {
    const bytes = Uint8Array.from(atob(attachment.data), (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return null;
  }
};

const describeCondition = (r) => ({
  title: conceptText(r.code) || 'Condition',
  status: r.clinicalStatus?.coding?.[0]?.code,
  sections: compact([
    section('Problem', [
      ['Code', conceptCode(r.code)],
      ['Category', (r.category || []).map(conceptText).filter(Boolean).join(', ')],
      ['Verification', cap(r.verificationStatus?.coding?.[0]?.code)],
      ['Severity', conceptText(r.severity)],
      ['Stage', conceptText(r.stage?.[0]?.summary)],
      ['Body site', (r.bodySite || []).map(conceptText).filter(Boolean).join(', ')],
    ]),
    section('Timeline', [
      ['Onset', date(r.onsetDateTime) || (r.onsetAge?.value != null ? `Age ${r.onsetAge.value}` : r.onsetString)],
      ['Resolved', date(r.abatementDateTime) || (r.abatementAge?.value != null ? `Age ${r.abatementAge.value}` : r.abatementString)],
      ['Recorded', date(r.recordedDate)],
      ['Encounter', refText(r.encounter)],
    ]),
    section('People', [
      ['Recorded by', refText(r.recorder)],
      ['Asserted by', refText(r.asserter)],
    ]),
    section('Evidence', (r.evidence || []).map((e, i) => [`Evidence ${i + 1}`, [...(e.code || []).map(conceptText), ...(e.detail || []).map(refText)].filter(Boolean).join(', ')])),
    noteSection(r),
  ]),
});

const describeMedicationRequest = (r) => {
  const d = r.dosageInstruction?.[0];
  const asNeeded = d?.asNeededBoolean ? 'Yes' : d?.asNeededCodeableConcept ? `For ${conceptText(d.asNeededCodeableConcept)}` : null;
  const dosage = getMedicationDosageDisplay(r);
  return {
    title: getMedicationName(r),
    status: r.status,
    sections: compact([
      section('Order', [
        ['Code', conceptCode(r.medicationCodeableConcept)],
        ['Intent', cap(r.intent)],
        ['Priority', cap(r.priority || 'routine')],
        ['Category', (r.category || []).map(conceptText).filter(Boolean).join(', ')],
        ['Course of therapy', conceptText(r.courseOfTherapyType)],
      ]),
      section('Dosage', [
        ['Instructions', dosage === 'No dosage information' ? null : dosage],
        ['Route', conceptText(d?.route)],
        ['As needed', asNeeded],
        ['Additional', (d?.additionalInstruction || []).map(conceptText).filter(Boolean).join('; ')],
        ...(r.dosageInstruction || []).slice(1).map((x, i) => [`Instruction ${i + 2}`, x.text]),
      ]),
      section('Dispense', [
        ['Quantity', quantity(r.dispenseRequest?.quantity)],
        ['Refills', r.dispenseRequest?.numberOfRepeatsAllowed],
        ['Supply', quantity(r.dispenseRequest?.expectedSupplyDuration)],
        ['Valid', period(r.dispenseRequest?.validityPeriod)],
      ]),
      section('Context', [
        ['Prescribed', dateTime(r.authoredOn)],
        ['Prescriber', refText(r.requester)],
        ['Reason', [...(r.reasonCode || []).map(conceptText), ...(r.reasonReference || []).map(refText)].filter(Boolean).join(', ')],
        ['Encounter', refText(r.encounter)],
        ['Replaces', refText(r.priorPrescription)],
        ['Substitution', r.substitution?.allowedBoolean === false ? 'Not allowed' : r.substitution?.allowedBoolean ? 'Allowed' : null],
        ['Status reason', conceptText(r.statusReason)],
      ]),
      noteSection(r),
    ]),
  };
};

const describeAllergy = (r) => ({
  title: conceptText(r.code) || 'Allergy',
  status: r.clinicalStatus?.coding?.[0]?.code,
  sections: compact([
    section('Allergy', [
      ['Code', conceptCode(r.code)],
      ['Type', cap(r.type)],
      ['Category', (r.category || []).map(cap).join(', ')],
      ['Criticality', cap(r.criticality)],
      ['Verification', cap(r.verificationStatus?.coding?.[0]?.code)],
    ]),
    section('Reactions', (r.reaction || []).map((x, i) => [
      (r.reaction || []).length > 1 ? `Reaction ${i + 1}` : 'Reaction',
      [
        (x.manifestation || []).map(conceptText).filter(Boolean).join(', '),
        x.severity && `${cap(x.severity)} severity`,
        x.exposureRoute && `via ${conceptText(x.exposureRoute)}`,
        x.description,
      ].filter(Boolean).join(' · '),
    ])),
    section('Timeline', [
      ['Onset', date(r.onsetDateTime) || (r.onsetAge?.value != null ? `Age ${r.onsetAge.value}` : null)],
      ['Last occurrence', date(r.lastOccurrence)],
      ['Recorded', date(r.recordedDate)],
      ['Encounter', refText(r.encounter)],
    ]),
    section('People', [
      ['Recorded by', refText(r.recorder)],
      ['Asserted by', refText(r.asserter)],
    ]),
    noteSection(r),
  ]),
});

const describeImmunization = (r) => ({
  title: conceptText(r.vaccineCode) || 'Immunization',
  status: r.status,
  sections: compact([
    section('Vaccine', [
      ['Code', conceptCode(r.vaccineCode)],
      ['Lot', r.lotNumber],
      ['Manufacturer', refText(r.manufacturer)],
      ['Expires', date(r.expirationDate)],
    ]),
    section('Administration', [
      ['Given', dateTime(r.occurrenceDateTime) || r.occurrenceString],
      ['Status reason', conceptText(r.statusReason)],
      ['Site', conceptText(r.site)],
      ['Route', conceptText(r.route)],
      ['Dose', quantity(r.doseQuantity)],
      ['Location', refText(r.location)],
      ['Performer', refList((r.performer || []).map((p) => p.actor))],
      ['Encounter', refText(r.encounter)],
      ['Primary source', r.primarySource === true ? 'Yes' : r.primarySource === false ? 'No' : null],
      ['Reason', (r.reasonCode || []).map(conceptText).filter(Boolean).join(', ')],
    ]),
    section('Series', (r.protocolApplied || []).map((p, i) => [
      (r.protocolApplied || []).length > 1 ? `Protocol ${i + 1}` : 'Protocol',
      [p.series, p.doseNumberPositiveInt != null && `dose ${p.doseNumberPositiveInt}${p.seriesDosesPositiveInt ? ` of ${p.seriesDosesPositiveInt}` : ''}`, p.doseNumberString].filter(Boolean).join(', '),
    ])),
    section('Reactions', (r.reaction || []).map((x, i) => [`Reaction ${i + 1}`, [date(x.date), refText(x.detail), x.reported ? 'reported' : null].filter(Boolean).join(' · ')])),
    noteSection(r),
  ]),
});

const describeProcedure = (r) => ({
  title: conceptText(r.code) || 'Procedure',
  status: r.status,
  sections: compact([
    section('Procedure', [
      ['Code', conceptCode(r.code)],
      ['Category', conceptText(r.category)],
      ['Status reason', conceptText(r.statusReason)],
      ['Body site', (r.bodySite || []).map(conceptText).filter(Boolean).join(', ')],
      ['Outcome', conceptText(r.outcome)],
    ]),
    section('When and where', [
      ['Performed', dateTime(r.performedDateTime) || (r.performedPeriod ? `${dateTime(r.performedPeriod.start) || '?'} – ${r.performedPeriod.end ? dateTime(r.performedPeriod.end) : 'ongoing'}` : r.performedString)],
      ['Location', refText(r.location)],
      ['Encounter', refText(r.encounter)],
      ['Performed by', (r.performer || []).map((p) => [refText(p.actor), conceptText(p.function)].filter(Boolean).join(' (') + (conceptText(p.function) ? ')' : '')).filter(Boolean).join(', ')],
      ['Recorded by', refText(r.recorder)],
    ]),
    section('Why', [
      ['Reason', [...(r.reasonCode || []).map(conceptText), ...(r.reasonReference || []).map(refText)].filter(Boolean).join(', ')],
    ]),
    section('Follow-up', [
      ['Complications', [...(r.complication || []).map(conceptText), ...(r.complicationDetail || []).map(refText)].filter(Boolean).join(', ')],
      ['Follow-up', (r.followUp || []).map(conceptText).filter(Boolean).join('; ')],
      ['Devices', (r.focalDevice || []).map((f) => [conceptText(f.action), refText(f.manipulated)].filter(Boolean).join(' ')).filter(Boolean).join(', ')],
      ['Report', refList(r.report)],
    ]),
    noteSection(r),
  ]),
});

const describeCarePlan = (r) => ({
  title: carePlanLabel(r),
  status: r.status,
  sections: compact([
    section('Plan', [
      ['Intent', cap(r.intent)],
      ['Category', (r.category || []).map((c) => c.text || c.coding?.map((k) => k.display || CARE_PLAN_CATEGORY_LABELS[k.code] || k.code).find(Boolean)).filter(Boolean).join(', ')],
      ['Period', period(r.period)],
      ['Description', r.description],
      ['Addresses', refList(r.addresses)],
      ['Care team', refList(r.careTeam)],
      ['Author', refText(r.author)],
      ['Created', date(r.created)],
      ['Encounter', refText(r.encounter)],
    ]),
    section('Activities', (r.activity || []).map((a, i) => [
      `Activity ${i + 1}`,
      [
        a.detail?.description || conceptText(a.detail?.code) || refText(a.reference),
        a.detail?.status && cap(a.detail.status),
        a.detail?.location && `at ${refText(a.detail.location)}`,
        a.detail?.scheduledString,
      ].filter(Boolean).join(' · '),
    ])),
    section('Goals', (r.goal || []).map((g, i) => [`Goal ${i + 1}`, refText(g)])),
    noteSection(r),
  ]),
});

const describeDocument = (r) => {
  const attachments = (r.content || []).map((c) => c.attachment).filter(Boolean);
  const textAttachment = attachments.find((a) => decodeAttachmentText(a) != null);
  return {
    title: r.description || conceptText(r.type) || 'Document',
    status: r.status,
    text: textAttachment ? decodeAttachmentText(textAttachment) : null,
    sections: compact([
      section('Document', [
        ['Type', [conceptText(r.type), conceptCode(r.type)].filter(Boolean).join(' · ')],
        ['Category', (r.category || []).map(conceptText).filter(Boolean).join(', ')],
        ['Doc status', cap(r.docStatus)],
        ['Date', dateTime(r.date)],
        ['Author', refList(r.author)],
        ['Custodian', refText(r.custodian)],
        ['Authenticated by', refText(r.authenticator)],
        ['Encounter', refList(r.context?.encounter)],
        ['Period', period(r.context?.period)],
        ['Setting', conceptText(r.context?.practiceSetting)],
      ]),
      section('Attachments', attachments
        .filter((a) => a !== textAttachment)
        .map((a, i) => [a.title || `Attachment ${i + 1}`, [a.contentType, a.size && `${Math.round(a.size / 1024)} KB`, a.url && 'linked'].filter(Boolean).join(' · ')])),
    ]),
  };
};

/** A bare `Type/id` reference as a detail row shows it, before it is resolved. */
export const REFERENCE_RE = /^[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/;

/** Every bare reference in a described resource's rows: what the dialog resolves. */
export const findReferences = (sections) => {
  const refs = new Set();
  sections.forEach((s) => s.rows.forEach((r) => {
    String(r.value).split(', ').forEach((part) => { if (REFERENCE_RE.test(part)) refs.add(part); });
  }));
  return [...refs];
};

/** One line that stands in for a referenced resource once it has been read. */
export const summarizeResource = (r) => {
  if (!r) return null;
  switch (r.resourceType) {
    case 'Encounter':
      return [conceptText(r.type?.[0]) || r.class?.display || 'Encounter', date(r.period?.start)].filter(Boolean).join(' · ');
    case 'Condition':
    case 'Observation':
    case 'Procedure':
    case 'ServiceRequest':
      return conceptText(r.code) || r.resourceType;
    case 'MedicationRequest':
      return getMedicationName(r);
    case 'Goal':
      return conceptText(r.description) || 'Goal';
    case 'CareTeam':
      return (r.participant || []).map((p) => refText(p.member)).filter(Boolean).join(', ') || r.name || 'Care team';
    case 'Practitioner':
    case 'Patient':
    case 'RelatedPerson':
      return (r.name?.[0] && formatPersonName(r.name[0])) || r.resourceType;
    case 'Organization':
    case 'Location':
      return r.name || r.resourceType;
    default:
      return r.resourceType;
  }
};

const DESCRIBERS = {
  Condition: describeCondition,
  MedicationRequest: describeMedicationRequest,
  AllergyIntolerance: describeAllergy,
  Immunization: describeImmunization,
  Procedure: describeProcedure,
  CarePlan: describeCarePlan,
  DocumentReference: describeDocument,
};

/** Which resource types have a Chart Review edit dialog. */
export const EDITABLE_TYPES = ['Condition', 'MedicationRequest', 'AllergyIntolerance', 'Immunization', 'Procedure'];

/**
 * @returns {{ title: string, status?: string, sections: Array<{heading: string, rows: Array<{label: string, value: any}>}>, text?: string|null }}
 */
export const describeResource = (resource) => {
  if (!resource) return { title: '', sections: [] };
  const describe = DESCRIBERS[resource.resourceType];
  if (!describe) {
    return {
      title: conceptText(resource.code) || resource.resourceType || 'Resource',
      status: resource.status,
      sections: [],
    };
  }
  return describe(resource);
};

export default describeResource;
