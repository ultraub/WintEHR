/**
 * The detail describer against Synthea-shaped resources: every field the
 * data carries reaches a row, nothing empty does.
 */
import { describeResource, carePlanLabel, decodeAttachmentText, conceptCode, findReferences, summarizeResource } from '../resourceDetailFields';

const row = (desc, heading, label) => desc.sections.find((s) => s.heading === heading)?.rows.find((r) => r.label === label)?.value;

describe('Condition', () => {
  const condition = {
    resourceType: 'Condition',
    clinicalStatus: { coding: [{ code: 'active' }] },
    verificationStatus: { coding: [{ code: 'confirmed' }] },
    category: [{ coding: [{ code: 'encounter-diagnosis', display: 'Encounter Diagnosis' }] }],
    code: { coding: [{ system: 'http://snomed.info/sct', code: '414545008', display: 'Ischemic heart disease (disorder)' }] },
    encounter: { reference: 'Encounter/e1' },
    onsetDateTime: '2012-08-03T10:00:00Z',
    recordedDate: '2012-08-03T10:00:00Z',
  };
  const desc = describeResource(condition);

  it('names the problem and its status', () => {
    expect(desc.title).toBe('Ischemic heart disease (disorder)');
    expect(desc.status).toBe('active');
  });
  it('shows the code with its system, the category, the encounter link', () => {
    expect(row(desc, 'Problem', 'Code')).toBe('SNOMED 414545008');
    expect(row(desc, 'Problem', 'Category')).toBe('Encounter Diagnosis');
    expect(row(desc, 'Problem', 'Verification')).toBe('Confirmed');
    expect(row(desc, 'Timeline', 'Encounter')).toBe('Encounter/e1');
    expect(row(desc, 'Timeline', 'Onset')).toMatch(/2012/);
  });
  it('drops sections with nothing in them', () => {
    expect(desc.sections.map((s) => s.heading)).toEqual(['Problem', 'Timeline']);
  });
});

describe('MedicationRequest', () => {
  const order = {
    resourceType: 'MedicationRequest',
    status: 'active',
    intent: 'order',
    category: [{ coding: [{ code: 'community', display: 'Community' }] }],
    medicationCodeableConcept: { coding: [{ system: 'http://www.nlm.nih.gov/research/umls/rxnorm', code: '477045', display: 'Chlorpheniramine Maleate 2 MG/ML Oral Solution' }] },
    encounter: { reference: 'Encounter/e2' },
    authoredOn: '1965-03-15T19:35:40Z',
    requester: { reference: 'Practitioner/2145', display: 'Dr. Elise948 Smitham825' },
    dosageInstruction: [{ sequence: 1, asNeededBoolean: true }],
  };
  const desc = describeResource(order);

  it('carries prescriber, encounter, code and as-needed into the view', () => {
    expect(desc.title).toBe('Chlorpheniramine Maleate 2 MG/ML Oral Solution');
    expect(row(desc, 'Order', 'Code')).toBe('RxNorm 477045');
    expect(row(desc, 'Context', 'Prescriber')).toBe('Dr. Elise Smitham');
    expect(row(desc, 'Context', 'Encounter')).toBe('Encounter/e2');
    expect(row(desc, 'Dosage', 'As needed')).toBe('Yes');
    expect(row(desc, 'Order', 'Priority')).toBe('Routine');
  });
});

describe('CarePlan', () => {
  it('is labelled by the clinical category Synthea puts after the US Core one', () => {
    expect(carePlanLabel({
      category: [
        { coding: [{ system: 'http://hl7.org/fhir/us/core/CodeSystem/careplan-category', code: 'assess-plan' }] },
        { coding: [{ system: 'http://snomed.info/sct', code: '326051000000105', display: 'Self-care interventions (procedure)' }] },
      ],
    })).toBe('Self-care interventions (procedure)');
  });
  it('spells out the US Core category when that is all there is', () => {
    expect(carePlanLabel({ category: [{ coding: [{ code: 'assess-plan' }] }] })).toBe('Assessment and plan of treatment');
  });
  it('prefers a title', () => {
    expect(carePlanLabel({ title: 'Diabetes plan', category: [{ coding: [{ code: 'assess-plan' }] }] })).toBe('Diabetes plan');
  });
  it('lists activities with their status and place', () => {
    const desc = describeResource({
      resourceType: 'CarePlan',
      status: 'active',
      intent: 'order',
      period: { start: '1965-03-25' },
      careTeam: [{ reference: 'CareTeam/ct1' }],
      activity: [{ detail: { code: { coding: [{ display: 'Allergy education' }] }, status: 'in-progress', location: { display: 'ATHOL MEMORIAL HOSPITAL' } } }],
    });
    expect(row(desc, 'Activities', 'Activity 1')).toBe('Allergy education · In progress · at ATHOL MEMORIAL HOSPITAL');
    expect(row(desc, 'Plan', 'Period')).toMatch(/ongoing/);
  });
});

describe('DocumentReference', () => {
  const text = '2026-06-29\n\n# Chief Complaint\nNo complaints.\n\nTemp 36.8 °C';
  const data = btoa(unescape(encodeURIComponent(text)));
  const doc = {
    resourceType: 'DocumentReference',
    status: 'current',
    type: { coding: [{ system: 'http://loinc.org', code: '34117-2', display: 'History and physical note' }] },
    date: '2026-06-29T17:35:40Z',
    author: [{ display: 'Dr. Elise948 Smitham825' }],
    custodian: { display: 'ATHOL MEMORIAL HOSPITAL' },
    content: [{ attachment: { contentType: 'text/plain; charset=utf-8', data } }],
    context: { encounter: [{ reference: 'Encounter/e3' }] },
  };
  const desc = describeResource(doc);

  it('decodes the note text, UTF-8 included', () => {
    expect(desc.text).toBe(text);
    expect(decodeAttachmentText({ contentType: 'application/pdf', data })).toBeNull();
    expect(decodeAttachmentText({ contentType: 'text/plain', data: '%%%' })).toBeNull();
  });
  it('shows type with LOINC, author, custodian and encounter; the text attachment is not listed twice', () => {
    expect(row(desc, 'Document', 'Type')).toBe('History and physical note · LOINC 34117-2');
    expect(row(desc, 'Document', 'Custodian')).toBe('ATHOL MEMORIAL HOSPITAL');
    expect(row(desc, 'Document', 'Encounter')).toBe('Encounter/e3');
    expect(desc.sections.find((s) => s.heading === 'Attachments')).toBeUndefined();
  });
});

describe('other types', () => {
  it('Immunization shows where it was given', () => {
    const desc = describeResource({
      resourceType: 'Immunization', status: 'completed',
      vaccineCode: { coding: [{ system: 'http://hl7.org/fhir/sid/cvx', code: '140', display: 'Influenza, seasonal' }] },
      occurrenceDateTime: '2017-01-13T19:35:40Z', primarySource: true, location: { display: 'NORTH QUABBIN FAMILY PHYSICIANS, PC' },
    });
    expect(row(desc, 'Vaccine', 'Code')).toBe('CVX 140');
    expect(row(desc, 'Administration', 'Location')).toBe('NORTH QUABBIN FAMILY PHYSICIANS, PC');
    expect(row(desc, 'Administration', 'Primary source')).toBe('Yes');
  });
  it('Procedure shows the whole period and the location', () => {
    const desc = describeResource({
      resourceType: 'Procedure', status: 'completed',
      code: { coding: [{ display: 'Assessment of health and social care needs (procedure)' }] },
      performedPeriod: { start: '2017-01-13T19:35:40Z', end: '2017-01-13T20:17:06Z' },
      location: { display: 'NORTH QUABBIN FAMILY PHYSICIANS, PC' },
    });
    expect(row(desc, 'When and where', 'Performed')).toMatch(/2017.*–.*2017/);
    expect(row(desc, 'When and where', 'Location')).toBe('NORTH QUABBIN FAMILY PHYSICIANS, PC');
  });
  it('AllergyIntolerance spells out type, category and criticality', () => {
    const desc = describeResource({
      resourceType: 'AllergyIntolerance', type: 'allergy', category: ['environment'], criticality: 'low',
      clinicalStatus: { coding: [{ code: 'active' }] }, code: { coding: [{ display: 'Allergy to substance (finding)' }] },
      reaction: [{ manifestation: [{ text: 'Hives' }], severity: 'moderate' }],
    });
    expect(row(desc, 'Allergy', 'Category')).toBe('Environment');
    expect(row(desc, 'Reactions', 'Reaction')).toBe('Hives · Moderate severity');
  });
  it('an unknown type still gets a title', () => {
    expect(describeResource({ resourceType: 'Observation', code: { text: 'Heart rate' }, status: 'final' })).toEqual({ title: 'Heart rate', status: 'final', sections: [] });
    expect(conceptCode({ coding: [{ system: 'http://loinc.org', code: '8867-4' }] })).toBe('LOINC 8867-4');
  });
});

describe('references', () => {
  it('finds every bare reference in the rows, once', () => {
    const desc = describeResource({
      resourceType: 'CarePlan', status: 'active',
      addresses: [{ reference: 'Condition/c1' }, { reference: 'Condition/c2' }],
      careTeam: [{ reference: 'CareTeam/t1' }], encounter: { reference: 'Encounter/e1', display: 'Named visit' },
    });
    expect(findReferences(desc.sections)).toEqual(['Condition/c1', 'Condition/c2', 'CareTeam/t1']);
  });
  it('summarizes what a reference points at', () => {
    expect(summarizeResource({ resourceType: 'Encounter', class: { display: 'ambulatory' }, period: { start: '2024-05-01' } })).toMatch(/ambulatory · .*2024/);
    expect(summarizeResource({ resourceType: 'Condition', code: { text: 'Prediabetes' } })).toBe('Prediabetes');
    expect(summarizeResource({ resourceType: 'CareTeam', participant: [{ member: { display: 'Dr. Elise948 Smitham825' } }, { member: { display: 'ATHOL MEMORIAL HOSPITAL' } }] })).toBe('Dr. Elise Smitham, ATHOL MEMORIAL HOSPITAL');
    expect(summarizeResource({ resourceType: 'Practitioner', name: [{ given: ['Emilee283'], family: 'Halvorson124', prefix: ['Dr.'] }] })).toMatch(/Emilee.*Halvorson/);
    expect(summarizeResource({ resourceType: 'Device' })).toBe('Device');
  });
});
