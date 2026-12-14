import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';

vi.mock('../../../../../services/CatalogIntegrationService', () => ({
  default: { getMedications: vi.fn().mockResolvedValue([]), getConditions: vi.fn().mockResolvedValue([]), getLabTests: vi.fn().mockResolvedValue([]) }
}));
vi.mock('../../../services/cdsStudioApi', () => ({ default: { listAllValueSets: vi.fn().mockResolvedValue([{ vs_id: 'vs-1', hapi_canonical_url: 'http://h/ValueSet/vs-1', title: 'ACE inhibitors' }]) } }));

import RuleBuilder from '../RuleBuilder';
import { emptyRule } from '../ruleModel';

const RULE = {
  rule_version: 2,
  sets: { ACEi: { kind: 'MedicationRequest', codes: { codes: [{ system: 'rx', code: '29046', display: 'lisinopril' }] }, status: ['active'], window: null } },
  named: { N: { select: 'count', of: 'ACEi' } },
  when: { all: [{ exists: 'ACEi' }] }
};

const Harness = ({ initial }) => {
  const [rule, setRule] = React.useState(initial);
  return <><RuleBuilder rule={rule} onChange={setRule} hookType="patient-view" /><pre data-testid="doc">{JSON.stringify(rule)}</pre></>;
};
const doc = () => JSON.parse(screen.getByTestId('doc').textContent);

describe('RuleBuilder', () => {
  beforeEach(() => vi.clearAllMocks());

  it('explains what is missing on an empty rule, then clears as sets and blocks arrive', async () => {
    render(<Harness initial={emptyRule()} />);
    expect(screen.getByTestId('rule-errors').textContent).toContain('Add at least one set');
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Lab results and vitals' }));
    expect(doc().sets.Lab).toMatchObject({ kind: 'Observation', status: ['final', 'amended', 'corrected'] });
    expect(screen.getByTestId('rule-errors').textContent).toContain('needs at least one block');
    fireEvent.click(screen.getAllByRole('button', { name: 'Add block' })[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'has at least one …' }));
    expect(doc().when).toEqual({ all: [{ exists: '' }] });
    expect(screen.getByTestId('rule-errors').textContent).toContain('when.1: pick a set');
  });

  it('renaming a set rewrites every reference to it', () => {
    render(<Harness initial={RULE} />);
    const name = within(screen.getByTestId('rule-set-ACEi')).getByLabelText('Set name');
    fireEvent.change(name, { target: { value: 'ACE inhibitors' } });
    fireEvent.blur(name);
    const d = doc();
    expect(Object.keys(d.sets)).toEqual(['ACE inhibitors']);
    expect(d.named.N.of).toBe('ACE inhibitors');
    expect(d.when.all[0]).toEqual({ exists: 'ACE inhibitors' });
  });

  it('a window checkbox adds a bounded window and removing a set drops it', () => {
    render(<Harness initial={RULE} />);
    fireEvent.click(within(screen.getByTestId('rule-set-ACEi')).getByLabelText('Only in a time window'));
    expect(doc().sets.ACEi.window).toEqual({ last: 1, unit: 'years' });
    fireEvent.change(screen.getByLabelText('Window length'), { target: { value: '18' } });
    expect(doc().sets.ACEi.window.last).toBe(18);
    fireEvent.click(screen.getByRole('button', { name: 'Remove set ACEi' }));
    expect(doc().sets).toEqual({});
  });

  it('named values default to the most recent of the first set and compare blocks offer a unit only for lab sets', async () => {
    render(<Harness initial={RULE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add named value' }));
    expect(doc().named['Latest ACEi']).toEqual({ select: 'latest', of: 'ACEi' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add block' })[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'value of … is' }));
    expect(doc().when.all[1]).toEqual({ compare: { left: '', op: '>=', value: 0, unit: null } });
    expect(screen.queryByLabelText('compare unit')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('rule-builder')).toBeTruthy());
  });
});
