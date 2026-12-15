import { mergeEdit } from '../fhirEditMerge';

const original = {
  resourceType: 'Condition',
  id: 'c1',
  encounter: { reference: 'Encounter/e1' },
  evidence: [{ detail: [{ reference: 'Observation/o1' }] }],
  severity: { text: 'Severe' },
  recordedDate: '2020-01-01',
};

it('keeps the fields the form never showed', () => {
  const out = mergeEdit(original, { resourceType: 'Condition', id: 'c1', severity: { text: 'Mild' } });
  expect(out.encounter.reference).toBe('Encounter/e1');
  expect(out.evidence).toHaveLength(1);
  expect(out.severity.text).toBe('Mild');
});

it('drops an owned field the form cleared', () => {
  const out = mergeEdit(original, { resourceType: 'Condition', id: 'c1' }, ['severity']);
  expect(out.severity).toBeUndefined();
  expect(out.recordedDate).toBe('2020-01-01');
});

it('a new resource passes through untouched', () => {
  const fresh = { resourceType: 'Condition', code: { text: 'x' } };
  expect(mergeEdit(null, fresh)).toBe(fresh);
  expect(mergeEdit({}, fresh)).toBe(fresh);
});
