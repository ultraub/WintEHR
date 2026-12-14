import { describe, it, expect } from 'vitest';
import {
  parseValueSetDeclarations,
  resolveValueSetReferences,
  refreshValueSetReferences,
} from '../valueSetReferences';

const CQL = `library Probe version '0.0.1'
using FHIR version '4.0.1'
valueset "ZZ Probe Stress": 'http://wintehr.example.org/ValueSet/zz-probe-stress'
  valueset "Diabetes": 'http://wintehr.example.org/ValueSet/diabetes'
context Patient
define Applicability: exists [Condition: "ZZ Probe Stress"]
`;

const CATALOG = [
  { vs_id: 'zz-probe-stress', name: 'ZZ Probe Stress', title: null, description: null,
    hapi_canonical_url: 'http://wintehr.example.org/ValueSet/zz-probe-stress', codes: [{ code: '73595000' }] },
];

describe('parseValueSetDeclarations', () => {
  it('finds every declaration line, in order, and nothing else', () => {
    expect(parseValueSetDeclarations(CQL)).toEqual([
      { name: 'ZZ Probe Stress', canonical_url: 'http://wintehr.example.org/ValueSet/zz-probe-stress' },
      { name: 'Diabetes', canonical_url: 'http://wintehr.example.org/ValueSet/diabetes' },
    ]);
    expect(parseValueSetDeclarations('')).toEqual([]);
    expect(parseValueSetDeclarations(undefined)).toEqual([]);
  });

  it('is safe to call repeatedly (no shared lastIndex)', () => {
    expect(parseValueSetDeclarations(CQL)).toHaveLength(2);
    expect(parseValueSetDeclarations(CQL)).toHaveLength(2);
  });
});

describe('resolveValueSetReferences', () => {
  it('matches by canonical URL and stubs the rest as external', () => {
    const rows = resolveValueSetReferences(parseValueSetDeclarations(CQL), CATALOG);
    expect(rows[0]).toMatchObject({ name: 'ZZ Probe Stress', vs_id: 'zz-probe-stress', unresolved: false });
    expect(rows[0].codes).toHaveLength(1);
    expect(rows[1]).toMatchObject({ name: 'Diabetes', vs_id: null, unresolved: true, codes: [] });
  });
});

describe('refreshValueSetReferences', () => {
  it('re-reads codes for rows already on the panel after a composer save', () => {
    const before = resolveValueSetReferences(parseValueSetDeclarations(CQL), CATALOG);
    const edited = [{ ...CATALOG[0], codes: [{ code: '73595000' }, { code: '314529007' }], title: 'Stress' }];
    const after = refreshValueSetReferences(before, edited);
    expect(after[0].codes).toHaveLength(2);
    expect(after[0].title).toBe('Stress');
    expect(after[1]).toEqual(before[1]);
  });
});
