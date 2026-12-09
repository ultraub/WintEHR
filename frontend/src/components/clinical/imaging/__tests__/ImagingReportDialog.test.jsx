/**
 * ImagingReportDialog report lookup.
 *
 * The patient-open warm caches only LAB DiagnosticReports, so a dialog that
 * read the cache alone never found radiology or echo reports and opened an
 * empty "Create" form. These tests pin the lookup: the dialog searches the
 * server, links on DiagnosticReport.imagingStudy, and prefers a report that
 * references the study over one that only shares its procedure code.
 */

import React from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import ImagingReportDialog from '../ImagingReportDialog';
import { useFHIRResource } from '../../../../contexts/FHIRResourceContext';

const executeHook = vi.fn(() => Promise.resolve({ cards: [] }));
vi.mock('../../../../hooks/cds/useCDSHooks', () => ({
  useCDSHooks: () => ({ executeHook }),
}));
vi.mock('../../cds/CDSCard', () => ({
  __esModule: true,
  default: ({ card }) => <div data-testid="cds-card">{card.summary}</div>,
}));

// What the mocked dialog's form holds when Save is clicked, and what Save did
let formStatus = 'preliminary';
let formFindings = 'Findings text long enough';
const saveResults = [];

vi.mock('../../../../contexts/FHIRResourceContext', () => ({ useFHIRResource: vi.fn() }));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'prac-7', username: 'drtest' } }) }));
vi.mock('../../../base/BaseResourceDialog', () => ({
  __esModule: true,
  default: ({
    resource, mode, initialValues, showStepper, initialPreview, steps, onSave, topContent, customActions
  }) => (
    <div
      data-testid="dialog"
      data-mode={mode}
      data-report={resource?.id || ''}
      data-stepper={showStepper ? String(steps.length) : 'off'}
      data-initial-preview={String(Boolean(initialPreview))}
    >
      {initialValues.impression}
      {topContent}
      {customActions({ ...initialValues, status: formStatus, findings: formFindings, impression: 'Impression' })}
      <button
        onClick={async () => {
          try {
            const result = await onSave(
              { ...initialValues, status: formStatus, findings: formFindings, impression: 'Impression' },
              mode,
              () => ({ ...initialValues, status: formStatus, findings: formFindings, impression: 'Impression' })
            );
            saveResults.push(result === false ? 'paused' : 'ok');
          } catch (e) {
            saveResults.push(e.message);
          }
        }}
      >
        save
      </button>
    </div>
  ),
}));

const CXR_CODE = { system: 'http://loinc.org', code: '36643-5' };
const study = (id) => ({ id, procedureCode: [{ coding: [CXR_CODE] }] });
const report = (id, studyId, extra = {}) => ({
  resourceType: 'DiagnosticReport',
  id,
  status: 'final',
  code: { coding: [CXR_CODE] },
  imagingStudy: studyId ? [{ reference: `ImagingStudy/${studyId}` }] : undefined,
  conclusion: `Impression of ${id}`,
  ...extra,
});

const mockContext = ({ cached = [], searched = [], searchFails = false } = {}) => {
  const searchResources = vi.fn(() =>
    searchFails ? Promise.reject(new Error('down')) : Promise.resolve({ resources: searched })
  );
  useFHIRResource.mockReturnValue({
    getPatientResources: vi.fn(() => cached),
    searchResources,
  });
  return searchResources;
};

beforeEach(() => {
  vi.clearAllMocks();
  executeHook.mockImplementation(() => Promise.resolve({ cards: [] }));
  formStatus = 'preliminary';
  formFindings = 'Findings text long enough';
  saveResults.length = 0;
});

test('finds a report on the server that the LAB-only cache does not hold', async () => {
  const searchResources = mockContext({
    cached: [{ resourceType: 'DiagnosticReport', id: 'lab-1', code: { coding: [] } }],
    searched: [report('rpt-cxr', 'cxr-1')],
  });

  render(<ImagingReportDialog open study={study('cxr-1')} patientId="pt-1" onClose={() => {}} />);

  const dialog = await screen.findByTestId('dialog');
  expect(dialog).toHaveAttribute('data-report', 'rpt-cxr');
  expect(dialog).toHaveAttribute('data-mode', 'edit');
  expect(dialog).toHaveTextContent('Impression of rpt-cxr');
  // the report opens as the rendered report, with the three form steps behind Edit
  expect(dialog).toHaveAttribute('data-initial-preview', 'true');
  expect(dialog).toHaveAttribute('data-stepper', '3');
  // forceRefresh: a cached search would hide a report saved a minute ago
  expect(searchResources).toHaveBeenCalledWith(
    'DiagnosticReport',
    expect.objectContaining({ patient: 'pt-1' }),
    true
  );
});

test('reopening after a save finds the saved report instead of a blank create form', async () => {
  const searchResources = mockContext({ searched: [] });
  const props = { study: study('cxr-1'), patientId: 'pt-1', onClose: () => {} };
  const { rerender } = render(<ImagingReportDialog open {...props} />);
  expect(await screen.findByTestId('dialog')).toHaveAttribute('data-report', '');

  rerender(<ImagingReportDialog open={false} {...props} />);
  searchResources.mockImplementation(() =>
    Promise.resolve({ resources: [report('rpt-saved', 'cxr-1')] })
  );
  rerender(<ImagingReportDialog open {...props} />);

  await waitFor(() =>
    expect(screen.getByTestId('dialog')).toHaveAttribute('data-report', 'rpt-saved')
  );
});

test('prefers the report that references the study over a same-code report', async () => {
  mockContext({
    searched: [report('rpt-newer', 'cxr-2'), report('rpt-older', 'cxr-1')],
  });

  render(<ImagingReportDialog open study={study('cxr-1')} patientId="pt-1" onClose={() => {}} />);

  expect(await screen.findByTestId('dialog')).toHaveAttribute('data-report', 'rpt-older');
});

test('falls back to the cache when the search fails', async () => {
  mockContext({ cached: [report('rpt-cached', 'cxr-1')], searchFails: true });

  render(<ImagingReportDialog open study={study('cxr-1')} patientId="pt-1" onClose={() => {}} />);

  expect(await screen.findByTestId('dialog')).toHaveAttribute('data-report', 'rpt-cached');
});

test('opens a blank create form when no report links to the study', async () => {
  mockContext({ searched: [] });

  render(
    <ImagingReportDialog
      open
      study={{ id: 'ct-1', procedureCode: [{ text: 'CT coronary angiography' }] }}
      patientId="pt-1"
      onClose={() => {}}
    />
  );

  const dialog = await screen.findByTestId('dialog');
  expect(dialog).toHaveAttribute('data-report', '');
  expect(dialog).toHaveAttribute('data-mode', 'add');
  expect(dialog).toHaveAttribute('data-initial-preview', 'false');
});

// ---------------------------------------------------------------------
// Draft report-* CDS hooks
// ---------------------------------------------------------------------

const hooksFired = () => executeHook.mock.calls.map(([hook]) => hook);
const callFor = (hook) => executeHook.mock.calls.find(([h]) => h === hook);
const card = (summary) => ({ uuid: summary, summary, indicator: 'info', source: { label: 'x' } });

const openDialog = async (props = {}) => {
  const utils = render(
    <ImagingReportDialog open study={study('cxr-1')} patientId="pt-1" onClose={() => {}} {...props} />
  );
  await screen.findByTestId('dialog');
  return utils;
};

const clickSave = async () => {
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(saveResults.length).toBeGreaterThan(0));
};

test('fires report-create after the lookup, without a reportId or null codings', async () => {
  mockContext({ searched: [] });
  await openDialog({ study: { id: 'x-1' } });

  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  const ctx = callFor('report-create')[1];
  expect(ctx).toMatchObject({ patientId: 'pt-1', status: 'preliminary' });
  expect(ctx.category[0].coding[0].code).toBe('RAD');
  expect(ctx).not.toHaveProperty('reportId');
  expect(ctx.procedure.coding.every(Boolean)).toBe(true);
});

test('fires report-view once with the report id and status when an existing report opens', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  await openDialog();

  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  expect(callFor('report-view')[1]).toMatchObject({ reportId: 'rpt-1', status: 'final' });
});

test('userId is a Practitioner reference built from the auth user id', async () => {
  mockContext({ searched: [] });
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  expect(callFor('report-create')[1].userId).toBe('Practitioner/prac-7');
});

test('reopening for another study does not fire for the previous report', async () => {
  const searchResources = mockContext({ searched: [report('rpt-A', 'cxr-1')] });
  const utils = await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));

  utils.rerender(
    <ImagingReportDialog open={false} study={study('cxr-1')} patientId="pt-1" onClose={() => {}} />
  );
  searchResources.mockImplementation(() => Promise.resolve({ resources: [] }));
  utils.rerender(
    <ImagingReportDialog open study={study('cxr-2')} patientId="pt-1" onClose={() => {}} />
  );
  await waitFor(() => expect(hooksFired()).toEqual(['report-view', 'report-create']));
  expect(executeHook.mock.calls.filter(([h]) => h === 'report-view')).toHaveLength(1);
});

test('a report-view answer that arrives after the dialog closed is ignored', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  let resolveView;
  executeHook.mockImplementation(() => new Promise(resolve => { resolveView = resolve; }));
  const utils = await openDialog();
  await waitFor(() => expect(resolveView).toBeDefined());

  utils.rerender(
    <ImagingReportDialog open={false} study={study('cxr-1')} patientId="pt-1" onClose={() => {}} />
  );
  await act(async () => { resolveView({ cards: [card('stale card')] }); });
  expect(screen.queryByText('stale card')).toBeNull();
});

test('report-view cards are shown', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  executeHook.mockImplementation(() => Promise.resolve({ cards: [card('Prior study note')] }));
  await openDialog();
  expect(await screen.findByText('Prior study note')).toBeInTheDocument();
});

// A save that returns the resource with a server id, as ImagingTab's does
const savingAs = (id = 'server-9') => vi.fn(resource => Promise.resolve({ ...resource, id }));

test('saving a new report as final: preliminary save, review with its id, final save, sign', async () => {
  mockContext({ searched: [] });
  const order = [];
  executeHook.mockImplementation(hook => { order.push(hook); return Promise.resolve({ cards: [] }); });
  const onSave = vi.fn(resource => {
    order.push(`save:${resource.status}`);
    return Promise.resolve({ ...resource, id: 'server-9' });
  });
  formStatus = 'final';
  await openDialog({ onSave });
  await waitFor(() => expect(order).toEqual(['report-create']));
  await clickSave();

  await waitFor(() => expect(order).toEqual([
    'report-create', 'save:preliminary', 'report-review', 'save:final', 'report-sign',
  ]));
  // The report is on the server before review, so review has its id; the
  // context status matches the draft in prefetch
  const review = callFor('report-review');
  expect(review[1]).toMatchObject({ reportId: 'server-9', status: 'preliminary' });
  expect(review[2].report.status).toBe('preliminary');
  // the final save updates that report instead of creating a second one
  expect(onSave.mock.calls[1][1]).toBe('edit');
  expect(onSave.mock.calls[1][0].id).toBe('server-9');
  const sign = callFor('report-sign');
  expect(sign[1]).toMatchObject({ reportId: 'server-9', status: 'final' });
  expect(sign[2].report.id).toBe('server-9');
});

test('a save that returns no id for a new report fails instead of reviewing a report with no id', async () => {
  mockContext({ searched: [] });
  const onSave = vi.fn(() => Promise.resolve());
  formStatus = 'final';
  await openDialog({ onSave });
  await clickSave();
  expect(saveResults[0]).toMatch(/id/);
  expect(hooksFired()).toEqual(['report-create']);
});

test('saving a preliminary report fires neither review nor sign', async () => {
  mockContext({ searched: [] });
  const onSave = savingAs();
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  await clickSave();
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(hooksFired()).toEqual(['report-create']);
});

test('final to amended fires review with status final, then sign with amended', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  const onSave = savingAs('rpt-1');
  formStatus = 'amended';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  await clickSave();

  await waitFor(() => expect(hooksFired()).toEqual(['report-view', 'report-review', 'report-sign']));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(callFor('report-review')[1]).toMatchObject({ reportId: 'rpt-1', status: 'final' });
  expect(callFor('report-sign')[1]).toMatchObject({ reportId: 'rpt-1', status: 'amended' });
});

test('amended saved as amended again is reviewed and signed again', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1', { status: 'amended' })] });
  formStatus = 'amended';
  await openDialog({ onSave: savingAs('rpt-1') });
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  await clickSave();
  await waitFor(() => expect(hooksFired()).toEqual(['report-view', 'report-review', 'report-sign']));
  expect(callFor('report-review')[1].status).toBe('amended');
});

test('final saved as final again fires no review or sign', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  const onSave = savingAs('rpt-1');
  formStatus = 'final';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  await clickSave();
  expect(onSave).toHaveBeenCalled();
  expect(hooksFired()).toEqual(['report-view']);
});

test('a rejected save never fires report-sign', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  const onSave = vi.fn(() => Promise.reject(new Error('server down')));
  formStatus = 'amended';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  await clickSave();

  expect(saveResults).toEqual(['server down']);
  expect(hooksFired()).toEqual(['report-view', 'report-review']);
});

test('review cards pause the save without an error; the same draft then saves without a second review', async () => {
  mockContext({ searched: [] });
  executeHook.mockImplementation(hook =>
    Promise.resolve({ cards: hook === 'report-review' ? [card('Consider addendum')] : [] })
  );
  const onSave = savingAs('s1');
  formStatus = 'final';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));

  await clickSave();
  // only the preliminary save so far; the dialog is told to stay open
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(saveResults).toEqual(['paused']);
  expect(await screen.findByText('Consider addendum')).toBeInTheDocument();
  expect(screen.getByText(/Save again to continue/)).toBeInTheDocument();

  saveResults.length = 0;
  await clickSave();
  expect(saveResults).toEqual(['ok']);
  expect(onSave).toHaveBeenCalledTimes(2);
  expect(onSave.mock.calls[1][0].id).toBe('s1'); // updated, not created again
  expect(hooksFired().filter(h => h === 'report-review')).toHaveLength(1);
  await waitFor(() => expect(hooksFired()).toContain('report-sign'));
});

test('editing the report after review cards gets it reviewed again', async () => {
  mockContext({ searched: [] });
  executeHook.mockImplementation(hook =>
    Promise.resolve({ cards: hook === 'report-review' ? [card('Consider addendum')] : [] })
  );
  formStatus = 'final';
  await openDialog({ onSave: savingAs('s1') });
  await clickSave();
  expect(saveResults).toEqual(['paused']);

  formFindings = 'Findings text changed after the review';
  saveResults.length = 0;
  await clickSave();
  expect(saveResults).toEqual(['paused']);
  expect(hooksFired().filter(h => h === 'report-review')).toHaveLength(2);
});

test('closing the dialog while report-review runs neither saves the final nor signs', async () => {
  mockContext({ searched: [] });
  let resolveReview;
  executeHook.mockImplementation(hook =>
    hook === 'report-review'
      ? new Promise(resolve => { resolveReview = resolve; })
      : Promise.resolve({ cards: [] })
  );
  const onSave = savingAs('s1');
  formStatus = 'final';
  const utils = await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(resolveReview).toBeDefined());

  utils.rerender(
    <ImagingReportDialog open={false} study={study('cxr-1')} patientId="pt-1" onClose={() => {}} onSave={onSave} />
  );
  await act(async () => { resolveReview({ cards: [] }); });

  expect(onSave).toHaveBeenCalledTimes(1); // the preliminary save only
  expect(hooksFired()).not.toContain('report-sign');
});

test('a late report-view answer does not clear the review cards', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  let resolveView;
  executeHook.mockImplementation(hook => {
    if (hook === 'report-view') return new Promise(resolve => { resolveView = resolve; });
    return Promise.resolve({ cards: hook === 'report-review' ? [card('Consider addendum')] : [] });
  });
  formStatus = 'amended';
  await openDialog({ onSave: savingAs('rpt-1') });
  await waitFor(() => expect(resolveView).toBeDefined());
  await clickSave();
  expect(await screen.findByText('Consider addendum')).toBeInTheDocument();

  await act(async () => { resolveView({ cards: [] }); });
  expect(screen.getByText('Consider addendum')).toBeInTheDocument();
});

describe('review timeout', () => {
  afterEach(() => vi.useRealTimers());

  test('a slow report-review waits 3 seconds, then the save goes ahead and its late cards are ignored', async () => {
    mockContext({ searched: [] });
    let resolveReview;
    executeHook.mockImplementation(hook =>
      hook === 'report-review'
        ? new Promise(resolve => { resolveReview = resolve; })
        : Promise.resolve({ cards: [] })
    );
    const onSave = savingAs('s1');
    formStatus = 'final';
    await openDialog({ onSave });
    await waitFor(() => expect(hooksFired()).toEqual(['report-create']));

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByText('save'));
    await act(async () => { await vi.advanceTimersByTimeAsync(2900); });
    expect(onSave).toHaveBeenCalledTimes(1); // preliminary only
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));

    await act(async () => { resolveReview({ cards: [card('late card')] }); });
    expect(screen.queryByText('late card')).toBeNull();
  });
});

test('a failing CDS hook never blocks the save', async () => {
  mockContext({ searched: [] });
  executeHook.mockImplementation(() => Promise.reject(new Error('cds down')));
  const onSave = savingAs('s1');
  formStatus = 'final';
  await openDialog({ onSave });
  await clickSave();
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(saveResults).toEqual(['ok']);
});

test('the Decision support button fires report-assist with the draft and its current status', async () => {
  mockContext({ searched: [] });
  executeHook.mockImplementation(hook =>
    Promise.resolve({ cards: hook === 'report-assist' ? [card('Assist card')] : [] })
  );
  formStatus = 'partial';
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));

  fireEvent.click(screen.getByText('Decision support'));
  expect(await screen.findByText('Assist card')).toBeInTheDocument();
  const [, ctx, prefetch] = callFor('report-assist');
  expect(ctx).toMatchObject({ patientId: 'pt-1', status: 'partial' });
  expect(ctx).not.toHaveProperty('reportId');
  expect(prefetch.report.resourceType).toBe('DiagnosticReport');
  expect(prefetch.report).not.toHaveProperty('id');
  expect(prefetch.report.conclusion).toBe('Impression');
});

test('Decision support says so when there are no suggestions', async () => {
  mockContext({ searched: [] });
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('Decision support'));
  expect(await screen.findByText(/no suggestions/)).toBeInTheDocument();
});

test('Decision support is disabled for a final report', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] });
  formStatus = 'final';
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  expect(screen.getByRole('button', { name: 'Decision support' })).toBeDisabled();
});

test.each(['corrected', 'appended', 'cancelled', 'entered-in-error', 'amended'])(
  'Decision support is disabled for a %s report',
  async (status) => {
    mockContext({ searched: [] });
    formStatus = status;
    await openDialog();
    await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
    expect(screen.getByRole('button', { name: 'Decision support' })).toBeDisabled();
  }
);

test('the preliminary pre-save is marked quiet, the final save is not', async () => {
  mockContext({ searched: [] });
  const onSave = savingAs('s1');
  formStatus = 'final';
  await openDialog({ onSave });
  await clickSave();
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  expect(onSave.mock.calls[0][2]).toEqual({ quiet: true });
  expect(onSave.mock.calls[1][2]).toBeUndefined();
});

test('the review notice says report review, and comes after the cards', async () => {
  mockContext({ searched: [] });
  executeHook.mockImplementation(hook =>
    Promise.resolve({ cards: hook === 'report-review' ? [card('Consider addendum')] : [] })
  );
  formStatus = 'final';
  await openDialog({ onSave: savingAs('s1') });
  await clickSave();
  const cardEl = await screen.findByText('Consider addendum');
  const notice = screen.getByText('Report review has suggestions. A preliminary copy has been saved. Review them, then Save again to continue.');
  expect(cardEl.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText(/Decision support has suggestions/)).toBeNull();
});

test('editing the findings while report-review is pending pauses instead of finalizing the old text', async () => {
  mockContext({ searched: [] });
  let resolveReview;
  executeHook.mockImplementation(hook =>
    hook === 'report-review'
      ? new Promise(resolve => { resolveReview = resolve; })
      : Promise.resolve({ cards: [] })
  );
  const onSave = savingAs('s1');
  formStatus = 'final';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(resolveReview).toBeDefined());

  formFindings = 'Findings text edited during the review';
  await act(async () => { resolveReview({ cards: [] }); });

  await waitFor(() => expect(saveResults).toEqual(['paused']));
  expect(onSave).toHaveBeenCalledTimes(1); // the preliminary save only
  expect(hooksFired()).not.toContain('report-sign');
  expect(screen.getByText(
    'The report changed while it was being reviewed. A preliminary copy has been saved. Save again to review the changes.'
  )).toBeInTheDocument();

  // the next Save reviews the new text
  saveResults.length = 0;
  executeHook.mockImplementation(() => Promise.resolve({ cards: [] }));
  await clickSave();
  expect(saveResults).toEqual(['ok']);
  expect(hooksFired().filter(h => h === 'report-review')).toHaveLength(2);
  expect(onSave.mock.calls[1][0].presentedForm).toBeDefined();
});

test('an existing preliminary report paused by review says the changes are not saved, not that a copy was saved', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1', { status: 'preliminary' })] });
  executeHook.mockImplementation(hook =>
    Promise.resolve({ cards: hook === 'report-review' ? [card('Consider addendum')] : [] })
  );
  const onSave = savingAs('rpt-1');
  formStatus = 'final';
  await openDialog({ onSave });
  await clickSave();
  await screen.findByText('Consider addendum');
  expect(screen.getByText(
    'Report review has suggestions. Your changes are not saved yet. Review them, then Save again to continue.'
  )).toBeInTheDocument();
  expect(screen.queryByText(/preliminary copy/)).toBeNull();
  expect(onSave).not.toHaveBeenCalled();
});

test('an existing preliminary report edited during review says the changes are not saved', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1', { status: 'preliminary' })] });
  let resolveReview;
  executeHook.mockImplementation(hook =>
    hook === 'report-review'
      ? new Promise(resolve => { resolveReview = resolve; })
      : Promise.resolve({ cards: [] })
  );
  const onSave = savingAs('rpt-1');
  formStatus = 'final';
  await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(resolveReview).toBeDefined());

  formFindings = 'Findings text edited during the review';
  await act(async () => { resolveReview({ cards: [] }); });

  await waitFor(() => expect(saveResults).toEqual(['paused']));
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByText(
    'The report changed while it was being reviewed. Your changes are not saved yet. Save again to review the changes.'
  )).toBeInTheDocument();
  expect(screen.queryByText(/preliminary copy/)).toBeNull();
});

test('a preliminary save that finishes after a reopen does not review, finalize or become the saved report', async () => {
  mockContext({ searched: [] });
  let finishPrelim;
  const onSave = vi.fn(resource => new Promise(resolve => {
    finishPrelim = () => resolve({ ...resource, id: 'late-1' });
  }));
  formStatus = 'final';
  const utils = await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(finishPrelim).toBeDefined());

  // closed, then reopened for the same study, all while the first save is in flight
  utils.rerender(
    <ImagingReportDialog open={false} study={study('cxr-1')} patientId="pt-1" onClose={() => {}} onSave={onSave} />
  );
  utils.rerender(
    <ImagingReportDialog open study={study('cxr-1')} patientId="pt-1" onClose={() => {}} onSave={onSave} />
  );
  await screen.findByTestId('dialog');
  await waitFor(() => expect(hooksFired().filter(h => h === 'report-create')).toHaveLength(2));
  await act(async () => { finishPrelim(); });

  await waitFor(() => expect(saveResults).toEqual(['paused']));
  expect(hooksFired()).not.toContain('report-review');
  expect(hooksFired()).not.toContain('report-sign');
  expect(onSave).toHaveBeenCalledTimes(1);

  // the late report was not adopted: the next save creates a new report
  formStatus = 'preliminary';
  onSave.mockImplementation(resource => Promise.resolve({ ...resource, id: 'new-2' }));
  await clickSave();
  expect(onSave.mock.calls[1][1]).toBe('add');
});

test('a save that finishes after the study changed returns false so it cannot close the next dialog', async () => {
  mockContext({ searched: [] });
  let finish;
  const onSave = vi.fn(resource => new Promise(resolve => {
    finish = () => resolve({ ...resource, id: 'a-1' });
  }));
  formStatus = 'preliminary';
  const utils = await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(finish).toBeDefined());

  utils.rerender(
    <ImagingReportDialog open study={study('cxr-2')} patientId="pt-1" onClose={() => {}} onSave={onSave} />
  );
  await screen.findByTestId('dialog');
  await act(async () => { finish(); });

  await waitFor(() => expect(saveResults).toEqual(['paused'])); // false: BaseResourceDialog keeps B open
});

test('a final save that finishes after the study changed still signs but returns false', async () => {
  mockContext({ searched: [] });
  let finishFinal;
  const onSave = vi.fn(resource => resource.status === 'final'
    ? new Promise(resolve => { finishFinal = () => resolve({ ...resource, id: 'a-1' }); })
    : Promise.resolve({ ...resource, id: 'a-1' }));
  formStatus = 'final';
  const utils = await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(finishFinal).toBeDefined());

  utils.rerender(
    <ImagingReportDialog open study={study('cxr-2')} patientId="pt-1" onClose={() => {}} onSave={onSave} />
  );
  await screen.findByTestId('dialog');
  await act(async () => { finishFinal(); });

  await waitFor(() => expect(saveResults).toEqual(['paused']));
  expect(hooksFired()).toContain('report-sign'); // the report was signed on the server
});

test('Decision support is disabled when the stored report is final even if the form says preliminary', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1')] }); // stored status: final
  formStatus = 'preliminary';
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  expect(screen.getByRole('button', { name: 'Decision support' })).toBeDisabled();
});

test('Decision support is enabled for a stored preliminary report with a preliminary form', async () => {
  mockContext({ searched: [report('rpt-1', 'cxr-1', { status: 'preliminary' })] });
  formStatus = 'preliminary';
  await openDialog();
  await waitFor(() => expect(hooksFired()).toEqual(['report-view']));
  expect(screen.getByRole('button', { name: 'Decision support' })).toBeEnabled();
});

test('unmounting the dialog while report-review is pending neither saves the final nor signs', async () => {
  mockContext({ searched: [] });
  let resolveReview;
  executeHook.mockImplementation(hook =>
    hook === 'report-review'
      ? new Promise(resolve => { resolveReview = resolve; })
      : Promise.resolve({ cards: [] })
  );
  const onSave = savingAs('s1');
  formStatus = 'final';
  const utils = await openDialog({ onSave });
  await waitFor(() => expect(hooksFired()).toEqual(['report-create']));
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(resolveReview).toBeDefined());

  utils.unmount();
  await act(async () => { resolveReview({ cards: [] }); });

  expect(onSave).toHaveBeenCalledTimes(1);
  expect(hooksFired()).not.toContain('report-sign');
});
