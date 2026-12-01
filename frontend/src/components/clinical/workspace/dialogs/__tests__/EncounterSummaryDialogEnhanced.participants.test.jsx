/**
 * EncounterSummaryDialogEnhanced Care Team rendering.
 *
 * Participants without a type (or typed SPRF) map to the colour 'default',
 * which is not a theme palette key. Reading theme.palette.default.main threw
 * during render, so clicking such an encounter opened nothing. Synthea always
 * types participants (PPRF), which is why stock patients never hit it.
 */

import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material/styles';
import { createMedicalTheme } from '../../../../../themes/medicalTheme';
import EncounterSummaryDialogEnhanced from '../EncounterSummaryDialogEnhanced';

vi.mock('../../../../../contexts/FHIRResourceContext', () => ({
  useFHIRResource: () => ({
    getPatientResources: () => [],
    currentPatient: null,
    searchResources: () => Promise.resolve({ resources: [] }),
    fetchPatientBundle: () => Promise.resolve(),
  }),
}));
vi.mock('../../../../../contexts/ClinicalWorkflowContext', () => ({
  useClinicalWorkflow: () => ({ publish: vi.fn() }),
  CLINICAL_EVENTS: {},
}));

const encounter = (participant) => ({
  resourceType: 'Encounter',
  id: 'enc-1',
  status: 'finished',
  class: { code: 'AMB' },
  type: [{ text: 'Cardiology follow-up' }],
  period: { start: '2026-11-19T15:00:00Z', end: '2026-11-19T15:45:00Z' },
  participant: [participant],
});

const renderDialog = (enc) =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createMedicalTheme('professional', 'light')}>
        <EncounterSummaryDialogEnhanced open onClose={() => {}} encounter={enc} patientId="pt-1" />
      </ThemeProvider>
    </MemoryRouter>
  );

test.each([
  ['an untyped participant', { individual: { reference: 'Practitioner/pr-1', display: 'Priya Raman, MD' } }],
  [
    'a secondary performer',
    {
      type: [{ coding: [{ code: 'SPRF' }] }],
      individual: { reference: 'Practitioner/pr-1', display: 'Priya Raman, MD' },
    },
  ],
])('opens for an encounter with %s', async (_label, participant) => {
  renderDialog(encounter(participant));

  expect(await screen.findByText('Priya Raman, MD')).toBeInTheDocument();
  expect(screen.getByText('Care Team')).toBeInTheDocument();
});
