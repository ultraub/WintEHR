import { describe, it, expect } from 'vitest';
import {
  emptyRule, emptySet, isRuleDocument, uniqueName, nodeType, emptyNode, renameReference, validateRule, cardPlaceholders, describeSet, KINDS
} from '../ruleModel';

const rule = () => ({
  rule_version: 2,
  sets: {
    ACEi: { kind: 'MedicationRequest', codes: { codes: [{ system: 'rx', code: '29046', display: 'lisinopril' }] }, status: ['active'], window: null },
    Potassium: { kind: 'Observation', codes: { codes: [{ system: 'loinc', code: '2823-3', display: 'Potassium' }] }, status: ['final'], window: { last: 6, unit: 'months' } }
  },
  named: { 'Latest K': { select: 'latest', of: 'Potassium' }, N: { select: 'count', of: 'ACEi' } },
  when: { all: [{ exists: 'ACEi' }, { not: { exists: 'Potassium' } }, { compare: { left: 'Latest K', op: '>', value: 5.5 } }, { count: { of: 'ACEi', op: '>=', value: 1 } }] }
});

describe('ruleModel', () => {
  it('recognises rule documents and not condition trees', () => {
    expect(isRuleDocument(emptyRule())).toBe(true);
    expect(isRuleDocument([{ type: 'group' }])).toBe(false);
    expect(isRuleDocument({ rule_version: 1 })).toBe(false);
    expect(isRuleDocument(null)).toBe(false);
  });

  it('new sets carry the kind default status; names are made unique', () => {
    expect(emptySet('Observation').status).toEqual(['final', 'amended', 'corrected']);
    expect(emptySet('Encounter').status).toEqual([]);
    expect(uniqueName('A1c', ['A1c', 'A1c 2'])).toBe('A1c 3');
    expect(uniqueName('"Quoted"', [])).toBe('Quoted');
    expect(uniqueName('', [])).toBe('Set');
  });

  it('renames a set everywhere it is referenced', () => {
    const r = renameReference(rule(), 'Potassium', 'K results');
    expect(Object.keys(r.sets)).toEqual(['ACEi', 'K results']);
    expect(r.named['Latest K'].of).toBe('K results');
    expect(r.when.all[1]).toEqual({ not: { exists: 'K results' } });
    const r2 = renameReference(r, 'Latest K', 'Last potassium');
    expect(r2.when.all[2].compare.left).toBe('Last potassium');
    expect(r2.named['Last potassium']).toBeDefined();
  });

  it('validates references, empty groups and selector kinds', () => {
    expect(validateRule(rule())).toEqual([]);
    expect(validateRule(emptyRule())).toContain('Add at least one set of clinical events');
    const bad = rule();
    bad.named.Peak = { select: 'max', of: 'ACEi' };
    bad.when = { all: [{ exists: 'Nope' }, { any: [] }, { compare: { left: 'Missing', op: '>', value: 'x' } }] };
    const errors = validateRule(bad);
    expect(errors).toEqual(expect.arrayContaining([
      'Peak: highest/lowest need a lab or vital set',
      'when.1: pick a set',
      'when.2: "any of" needs at least one block',
      'when.3: pick a named value to compare',
      'when.3: the comparison needs a number'
    ]));
  });

  it('lists card placeholders per named selection', () => {
    expect(cardPlaceholders(rule())).toEqual(['{Latest K.value}', '{Latest K.unit}', '{Latest K.date}', '{N}']);
  });

  it('describes a set in one line and builds empty nodes of every type', () => {
    expect(describeSet('Potassium', rule().sets.Potassium)).toBe('Potassium: lab results and vitals, Potassium, status final, result date in the last 6 months');
    for (const t of ['exists', 'count', 'compare', 'age', 'gender', 'all', 'any', 'none', 'not']) expect(nodeType(emptyNode(t))).toBe(t);
    expect(KINDS.map((k) => k.id)).toContain('Observation');
  });
});
