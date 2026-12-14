import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

vi.mock('../../../services/cdsStudioApi', () => ({ default: { compileRule: vi.fn() } }));

import cdsStudioApi from '../../../services/cdsStudioApi';
import RuleCQLPreview, { COMPILE_DEBOUNCE_MS } from '../RuleCQLPreview';

const TREE = [{ type: 'group', operator: 'AND', conditions: [
  { type: 'condition', dataSource: 'patient.age', operator: '>=', value: 65, catalogSelection: null }
] }];
const OK = { ok: true, cql: "library X version '0.0.1'\ndefine Applicability: AgeInYears() >= 65\n", library_name: 'X', rule: {}, issues: [], warnings: ['set w'], hapi_issues: [] };

describe('RuleCQLPreview', () => {
  beforeEach(() => { vi.useFakeTimers(); cdsStudioApi.compileRule.mockReset(); });
  afterEach(() => vi.useRealTimers());

  it('compiles only once opened, debounced, with the service fields', async () => {
    cdsStudioApi.compileRule.mockResolvedValue(OK);
    render(<RuleCQLPreview conditions={TREE} cardConfig={{ summary: 's' }} serviceId="svc" hookType="order-select" onEject={() => {}} />);
    expect(cdsStudioApi.compileRule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Show CQL' }));
    expect(cdsStudioApi.compileRule).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS); });

    expect(cdsStudioApi.compileRule).toHaveBeenCalledTimes(1);
    expect(cdsStudioApi.compileRule).toHaveBeenCalledWith({ serviceId: 'svc', hookType: 'order-select', conditions: TREE, cardConfig: { summary: 's' } });
    expect(screen.getByTestId('rule-cql-text').textContent).toContain('AgeInYears() >= 65');
    expect(screen.getByTestId('rule-cql-warnings').textContent).toContain('set w');
  });

  it('collapses rapid edits into one compile', async () => {
    cdsStudioApi.compileRule.mockResolvedValue(OK);
    const { rerender } = render(<RuleCQLPreview conditions={TREE} cardConfig={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show CQL' }));
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS / 2); });
    const edited = [{ ...TREE[0], conditions: [{ ...TREE[0].conditions[0], value: 70 }] }];
    rerender(<RuleCQLPreview conditions={edited} cardConfig={{}} />);
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS); });
    expect(cdsStudioApi.compileRule).toHaveBeenCalledTimes(1);
    expect(cdsStudioApi.compileRule.mock.calls[0][0].conditions).toEqual(edited);
  });

  it('shows the issues when the rule cannot be compiled', async () => {
    cdsStudioApi.compileRule.mockResolvedValue({ ok: false, cql: '', library_name: '', rule: null, issues: ['lab.value: needs a catalog selection with a code'], warnings: [], hapi_issues: [] });
    render(<RuleCQLPreview conditions={TREE} cardConfig={{}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show CQL' }));
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS); });
    expect(screen.getByTestId('rule-cql-issues').textContent).toContain('needs a catalog selection');
    expect(screen.queryByTestId('rule-cql-text')).toBeNull();
  });

  it('asks nothing of the server for an empty tree, and ejects the compiled text', async () => {
    cdsStudioApi.compileRule.mockResolvedValue(OK);
    const onEject = vi.fn();
    const { rerender } = render(<RuleCQLPreview conditions={[{ type: 'group', operator: 'AND', conditions: [] }]} cardConfig={{}} onEject={onEject} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show CQL' }));
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS); });
    expect(cdsStudioApi.compileRule).not.toHaveBeenCalled();
    expect(screen.getByText('Add a condition to see its CQL.')).toBeTruthy();

    rerender(<RuleCQLPreview conditions={TREE} cardConfig={{}} onEject={onEject} />);
    await act(async () => { vi.advanceTimersByTime(COMPILE_DEBOUNCE_MS); });
    fireEvent.click(screen.getByRole('button', { name: 'Open in CQL editor' }));
    expect(onEject).toHaveBeenCalledWith(OK.cql);
  });
});
