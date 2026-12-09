/**
 * CDS cards in the real BaseResourceDialog. An existing report opens on the
 * rendered preview, which replaces the form; cards must show in both views.
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ImagingReportDialog from '../ImagingReportDialog';
import { useFHIRResource } from '../../../../contexts/FHIRResourceContext';

const executeHook = vi.fn(() =>
  Promise.resolve({
    cards: [{ uuid: 'c1', summary: 'Prior study note', indicator: 'info', source: { label: 'x' } }],
  })
);

vi.mock('../../../../hooks/cds/useCDSHooks', () => ({ useCDSHooks: () => ({ executeHook }) }));
vi.mock('../../../../contexts/FHIRResourceContext', () => ({ useFHIRResource: vi.fn() }));
vi.mock('../../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'prac-7' } }) }));
vi.mock('../../cds/CDSCard', () => ({
  __esModule: true,
  default: ({ card }) => <div data-testid="cds-card">{card.summary}</div>,
}));

test('report-view cards show in the preview and stay after switching to the form', async () => {
  useFHIRResource.mockReturnValue({
    getPatientResources: vi.fn(() => []),
    searchResources: vi.fn(() =>
      Promise.resolve({
        resources: [{
          resourceType: 'DiagnosticReport',
          id: 'rpt-1',
          status: 'final',
          imagingStudy: [{ reference: 'ImagingStudy/cxr-1' }],
          conclusion: 'Clear lungs',
        }],
      })
    ),
  });

  render(<ImagingReportDialog open study={{ id: 'cxr-1' }} patientId="pt-1" onClose={() => {}} />);

  // preview mode first: the card is visible there
  expect(await screen.findByTestId('cds-card')).toHaveTextContent('Prior study note');
  expect(screen.getByText('Review the information below before saving.')).toBeInTheDocument();

  // switch to the form: the card is still there
  fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
  expect(screen.getByTestId('cds-card')).toBeInTheDocument();
  expect(screen.queryByText('Review the information below before saving.')).toBeNull();
});
