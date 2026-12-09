/**
 * ImagingTab wiring for the imaging report dialog.
 *
 * The dialog calls its onSave prop and never persists anything itself. When
 * ImagingTab passed no onSave, every report save threw "onSave is not a
 * function" and nothing reached the server. These tests render ImagingTab and
 * pin that the dialog gets a callback that creates or updates the report.
 */

import React from 'react';
import { render, waitFor, act, screen } from '@testing-library/react';
import ImagingTab from '../ImagingTab';
import { fhirClient } from '../../../../../core/fhir/services/fhirClient';

const dialogProps = { current: null };
const dialogLife = { mounts: 0, unmounts: 0 };
const enqueueSnackbar = vi.fn();
// Stable across renders: a new mock per render makes ImagingTab reload in a loop
const searchResources = vi.fn(() => Promise.resolve({ resources: [] }));
const addResource = vi.fn();

vi.mock('../../../imaging/ImagingReportDialog', () => ({
  __esModule: true,
  default: function MockReportDialog(props) {
    dialogProps.current = props;
    React.useEffect(() => {
      dialogLife.mounts += 1;
      return () => { dialogLife.unmounts += 1; };
    }, []);
    return null;
  },
}));
vi.mock('../../../imaging/DICOMViewer', () => ({ __esModule: true, default: () => null }));
vi.mock('../../../imaging/DownloadDialog', () => ({ __esModule: true, default: () => null }));
vi.mock('../../../imaging/ShareDialog', () => ({ __esModule: true, default: () => null }));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar }) }));
vi.mock('../../../../../contexts/FHIRResourceContext', () => ({
  useFHIRResource: () => ({
    currentPatient: { id: 'pt-1' },
    searchResources,
    addResource,
  }),
}));
vi.mock('../../../../../contexts/ClinicalWorkflowContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useClinicalWorkflow: () => ({ publish: vi.fn(), subscribe: vi.fn(() => () => {}) }),
}));
vi.mock('../../../../../services/websocket', () => ({
  __esModule: true,
  default: {
    subscribeToPatient: vi.fn(() => Promise.resolve(null)),
    unsubscribeFromPatient: vi.fn(),
  },
}));
vi.mock('../../../../../core/fhir/services/fhirClient', () => ({
  fhirClient: { create: vi.fn(), update: vi.fn() },
}));

const renderTab = async () => {
  render(<ImagingTab patientId="pt-1" />);
  await waitFor(() => expect(dialogProps.current).not.toBeNull());
  return dialogProps.current;
};

beforeEach(() => {
  vi.clearAllMocks();
  searchResources.mockImplementation(() => Promise.resolve({ resources: [] }));
  dialogProps.current = null;
  dialogLife.mounts = 0;
  dialogLife.unmounts = 0;
});

test('passes the report dialog an onSave callback', async () => {
  const props = await renderTab();
  expect(typeof props.onSave).toBe('function');
});

test('a new report is created without its temporary client id and the saved resource returned', async () => {
  fhirClient.create.mockResolvedValue({ resourceType: 'DiagnosticReport', id: 'server-1', status: 'final' });
  const props = await renderTab();

  const saved = await props.onSave(
    { resourceType: 'DiagnosticReport', id: 'diagnostic-report-123', status: 'final' },
    'add'
  );

  expect(fhirClient.create).toHaveBeenCalledWith('DiagnosticReport', {
    resourceType: 'DiagnosticReport',
    status: 'final',
  });
  expect(saved.id).toBe('server-1');
  expect(addResource).toHaveBeenCalledWith('DiagnosticReport', saved);
  expect(enqueueSnackbar).toHaveBeenCalledWith('Imaging report saved', { variant: 'success' });
});

test('an existing report is updated by id', async () => {
  const report = { resourceType: 'DiagnosticReport', id: 'rpt-1', status: 'amended' };
  fhirClient.update.mockResolvedValue(report);
  const props = await renderTab();

  const saved = await props.onSave(report, 'edit');

  expect(fhirClient.update).toHaveBeenCalledWith('DiagnosticReport', 'rpt-1', report);
  expect(fhirClient.create).not.toHaveBeenCalled();
  expect(saved).toBe(report);
});

test('a failed save rejects so the dialog stays open', async () => {
  fhirClient.create.mockRejectedValue(new Error('server down'));
  const props = await renderTab();

  await expect(props.onSave({ resourceType: 'DiagnosticReport', status: 'final' }, 'add'))
    .rejects.toThrow('server down');
  expect(enqueueSnackbar).not.toHaveBeenCalled();
  expect(addResource).not.toHaveBeenCalled();
});

test('saving does not reload the study list', async () => {
  fhirClient.create.mockResolvedValue({ resourceType: 'DiagnosticReport', id: 'server-1' });
  const props = await renderTab();
  const searches = searchResources.mock.calls.length;

  await props.onSave({ resourceType: 'DiagnosticReport', status: 'preliminary' }, 'add');

  expect(searchResources.mock.calls.length).toBe(searches);
});

test('a slow refresh of the study list does not unmount the report dialog', async () => {
  const study = { resourceType: 'ImagingStudy', id: 's1', status: 'available', description: 'CT' };
  searchResources.mockImplementation(() =>
    Promise.resolve({ resources: [study], entry: [{ resource: study }] }));
  await renderTab();
  const unmountsBefore = dialogLife.unmounts;

  // The Refresh button reloads the list; hold the next search open
  let release;
  searchResources.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
  const refresh = (await screen.findAllByRole('button', { name: /refresh/i }))[0];
  await act(async () => { refresh.click(); });
  expect(dialogLife.unmounts).toBe(unmountsBefore);
  // the page stays up and says it is refreshing
  expect(screen.getByRole('progressbar', { name: /refreshing imaging studies/i })).toBeInTheDocument();
  await act(async () => { release({ resources: [study] }); });
});

test('a quiet intermediate save persists without the saved message', async () => {
  fhirClient.create.mockResolvedValue({ resourceType: 'DiagnosticReport', id: 'server-1' });
  const props = await renderTab();

  await props.onSave({ resourceType: 'DiagnosticReport', status: 'preliminary' }, 'add', { quiet: true });

  expect(fhirClient.create).toHaveBeenCalled();
  expect(addResource).toHaveBeenCalled();
  expect(enqueueSnackbar).not.toHaveBeenCalled();
});
