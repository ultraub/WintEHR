import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RuleExplanation from '../RuleExplanation';
import CohortPreview from '../CohortPreview';
import { describeNode, rootChecks } from '../../builders/ruleModel';

const EXPLANATION = {
  error: null, elapsed_ms: 120, applicability: true,
  checks: [{ name: 'Check 1', value: true }, { name: 'Check 2', value: true }],
  sets: [
    { name: 'ACE inhibitor orders', count: 2, items: [{ id: 'm1', resourceType: 'MedicationRequest', display: 'lisinopril 10 MG Oral Tablet', date: '2024-03-01T10:00:00Z', status: 'active' }] },
    { name: 'Recent potassium results', count: 0, items: [] }
  ],
  named: [{ name: 'Latest potassium', value: null, quantity: { value: 4.2, unit: 'mmol/L' }, date: '2023-01-05' }],
  card: { summary: 'Potassium not checked', detail: 'Last potassium 4.2 mmol/L on 2023-01-05.' }
};

describe('RuleExplanation', () => {
  it('shows the checks with their labels, the sets with counts and records, named values and the card text', () => {
    render(<RuleExplanation explanation={EXPLANATION} checkLabels={['has at least one ACE inhibitor orders', 'no Recent potassium results']} />);
    expect(screen.getByText('Rule is true for this patient')).toBeTruthy();
    const checks = screen.getAllByTestId('rule-check');
    expect(checks).toHaveLength(2);
    expect(checks[0].textContent).toContain('has at least one ACE inhibitor orders');
    expect(screen.getByText('2 records')).toBeTruthy();
    expect(screen.getByText('0 records')).toBeTruthy();
    expect(screen.getByText('lisinopril 10 MG Oral Tablet')).toBeTruthy();
    expect(screen.getByText('2024-03-01')).toBeTruthy();
    expect(screen.getByTestId('rule-named-result').textContent).toContain('4.2 mmol/L');
    expect(screen.getByText('Last potassium 4.2 mmol/L on 2023-01-05.')).toBeTruthy();
  });

  it('shows an engine error and a flat define table for a cql-based service', () => {
    render(<RuleExplanation explanation={{ error: 'ClassCastException in SearchTask', applicability: null, defines: { Applicability: null, Visits: [{ id: 'e1' }] } }} />);
    expect(screen.getByTestId('rule-explanation-error').textContent).toContain('ClassCastException');
    expect(screen.getByText('Rule is false for this patient')).toBeTruthy();
    expect(screen.getByText('Visits')).toBeTruthy();
  });
});

describe('CohortPreview', () => {
  it('runs on request and lets a row pick the patient', () => {
    const onRun = vi.fn(); const onPick = vi.fn();
    const cohort = { evaluated: 2, fired: 1, errors: 0, total_time_ms: 300, patients: [
      { patient_id: 'p1', name: 'Ann A', birth_date: '1950-01-01', gender: 'female', fired: true, elapsed_ms: 90, error: null },
      { patient_id: 'p2', name: '', birth_date: null, fired: false, elapsed_ms: 80, error: null }] };
    render(<CohortPreview cohort={cohort} loading={false} onRun={onRun} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run again' }));
    expect(onRun).toHaveBeenCalled();
    expect(screen.getByText('1 of 2 fire · 300 ms')).toBeTruthy();
    expect(screen.getByText('fires')).toBeTruthy();
    expect(screen.getByText('quiet')).toBeTruthy();
    fireEvent.click(screen.getAllByTestId('cohort-row')[0]);
    expect(onPick).toHaveBeenCalledWith(cohort.patients[0]);
  });
});

describe('describeNode / rootChecks', () => {
  it('reads like the builder and mirrors the compiler\'s Check numbering', () => {
    const rule = { when: { all: [{ exists: 'ACEi' }, { not: { exists: 'K' } }, { age: { op: '>=', value: 65 } }, { any: [{ gender: 'female' }, { compare: { left: 'Latest K', op: '>', value: 5, unit: 'mmol/L' } }] }] } };
    expect(rootChecks(rule)).toEqual(['has at least one ACEi', 'no K', 'patient age >= 65', 'any of: patient gender is female; Latest K > 5 mmol/L']);
    expect(rootChecks({ when: { all: [{ all: [{ count: { of: 'ED', op: '>=', value: 3 } }] }] } })).toEqual(['count of ED >= 3']);
    expect(rootChecks({ when: { none: [{ exists: 'A' }, { exists: 'B' }] } })).toEqual(['has at least one A', 'has at least one B']);
    expect(describeNode({ not: { age: { op: '<', value: 18 } } })).toBe('not (patient age < 18)');
  });
});
