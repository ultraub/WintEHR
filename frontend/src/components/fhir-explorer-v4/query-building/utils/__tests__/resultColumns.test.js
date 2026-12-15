import {
  availableColumnsFor, defaultColumnsFor, cellValue, columnLabel, cellLayout, pageInfo, formatCount, formatFhirDate,
} from '../resultColumns';

const obs = {
  resourceType: 'Observation', id: 'p4d-clin-hf002-lab-bun-v3', status: 'final',
  meta: { lastUpdated: '2026-12-01T19:46:23.636+00:00' },
  category: [{ coding: [{ code: 'laboratory' }] }],
  code: { coding: [{ system: 'http://loinc.org', code: '3094-0', display: 'Urea nitrogen [Mass/volume] in Serum or Plasma' }] },
  subject: { reference: 'Patient/p4d-clin-hf002' },
  effectiveDateTime: '2026-11-19T15:10:00Z',
  valueQuantity: { value: 18.4, unit: 'mg/dL' },
};

describe('result columns', () => {
  it('an Observation opens on code, value, date, patient and status, not id/type/lastUpdated', () => {
    expect(defaultColumnsFor([obs])).toEqual(['code', 'value', 'effective', 'subject', 'status']);
    expect(availableColumnsFor([obs])).toEqual(expect.arrayContaining(['id', 'lastUpdated', 'encounter']));
  });

  it('an unknown type opens on id plus the common fields it carries', () => {
    expect(defaultColumnsFor([{ resourceType: 'Basic', id: 'b1', status: 'active' }])).toEqual(['id', 'status']);
    expect(defaultColumnsFor([])).toEqual(['id']);
  });

  it('cells go through the shared formatters', () => {
    expect(cellValue(obs, 'code')).toBe('Urea nitrogen');
    expect(cellValue(obs, 'value')).toBe('18.4 mg/dL');
    expect(cellValue(obs, 'effective')).toMatch(/^Nov 19, 2026/);
    expect(cellValue(obs, 'subject')).toBe('Patient/p4d-clin-hf002');
    expect(cellValue(obs, 'lastUpdated')).toMatch(/^Dec 1, 2026/);
    expect(cellValue(obs, 'encounter')).toBe('');
  });

  it('handles the value[x] choices and a blood-pressure component', () => {
    expect(cellValue({ valueCodeableConcept: { text: 'Positive' } }, 'value')).toBe('Positive');
    expect(cellValue({ valueBoolean: false }, 'value')).toBe('No');
    expect(cellValue({
      component: [
        { code: { coding: [{ display: 'Systolic blood pressure' }] }, valueQuantity: { value: 120, unit: 'mm[Hg]' } },
        { code: { coding: [{ display: 'Diastolic blood pressure' }] }, valueQuantity: { value: 80, unit: 'mm[Hg]' } },
      ],
    }, 'value')).toBe('Systolic blood pressure: 120 mmHg · Diastolic blood pressure: 80 mmHg');
  });

  it('a patient opens on name, birth date and sex', () => {
    const p = { resourceType: 'Patient', id: 'x', name: [{ given: ['Billye'], family: 'Stehr123' }], birthDate: '1954-03-02', gender: 'female' };
    expect(defaultColumnsFor([p])).toEqual(['name', 'birthDate', 'gender', 'identifier', 'id']);
    expect(cellValue(p, 'name')).toBe('Billye Stehr');
    expect(cellValue(p, 'birthDate')).toBe('Mar 2, 1954');
  });

  it('labels are words, not camelCase', () => {
    expect(columnLabel('clinicalStatus')).toBe('Clinical status');
    expect(columnLabel('subject')).toBe('Patient');
    expect(columnLabel('somethingElse')).toBe('SomethingElse');
  });

  it('ids and bare references are one monospace line; dates do not wrap', () => {
    expect(cellLayout('id', 'p4d-clin-hf002-lab-bun-v3')).toBe('mono');
    expect(cellLayout('subject', 'Patient/p4d-hf-001')).toBe('mono');
    expect(cellLayout('subject', 'Eleanor Bennett')).toBe('wrap');
    expect(cellLayout('effective', 'Nov 19, 2026 15:10')).toBe('nowrap');
    expect(cellLayout('code', 'Urea nitrogen')).toBe('wrap');
  });

  it('dates keep their precision', () => {
    expect(formatFhirDate('2020')).toBe('2020');
    expect(formatFhirDate('2020-05')).toBe('May 2020');
    expect(formatFhirDate('not a date')).toBe('not a date');
  });
});

describe('pageInfo', () => {
  it('reads the page position off HAPI\'s self link', () => {
    const info = pageInfo({
      resources: new Array(10).fill({}), total: 71301,
      bundle: { link: [{ relation: 'self', url: 'http://h/fhir/R4?_getpages=abc&_getpagesoffset=20&_count=10' }] },
    });
    expect(info).toEqual({ rows: 10, total: 71301, from: 21, to: 30, page: 3, pages: 7131 });
  });

  it('a first page has no offset in its link', () => {
    const info = pageInfo({ resources: new Array(200).fill({}), total: 24817, bundle: { link: [{ relation: 'self', url: 'http://h/fhir/R4/Observation?category=vital-signs' }] } });
    expect(info).toMatchObject({ from: 1, to: 200, page: 1, pages: 125 });
  });

  it('without a total there is no page count', () => {
    expect(pageInfo({ resources: [{}], total: undefined, bundle: {} }).pages).toBeNull();
    expect(pageInfo(null)).toBeNull();
  });

  it('counts carry a thousands separator', () => {
    expect(formatCount(71301)).toBe('71,301');
    expect(formatCount(undefined)).toBe('');
  });
});
