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
import { render, screen, waitFor } from '@testing-library/react';
import ImagingReportDialog from '../ImagingReportDialog';
import { useFHIRResource } from '../../../../contexts/FHIRResourceContext';

vi.mock('../../../../contexts/FHIRResourceContext', () => ({ useFHIRResource: vi.fn() }));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../../base/BaseResourceDialog', () => ({
  __esModule: true,
  default: ({ resource, mode, initialValues, showStepper, initialPreview, steps }) => (
    <div
      data-testid="dialog"
      data-mode={mode}
      data-report={resource?.id || ''}
      data-stepper={showStepper ? String(steps.length) : 'off'}
      data-initial-preview={String(Boolean(initialPreview))}
    >
      {initialValues.impression}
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
