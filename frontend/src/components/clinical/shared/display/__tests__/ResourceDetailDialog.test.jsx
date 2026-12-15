import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
vi.mock('../../../../../core/fhir/services/fhirClient', () => ({
  fhirClient: { read: vi.fn() },
}));
import { fhirClient } from '../../../../../core/fhir/services/fhirClient';
import ResourceDetailDialog from '../ResourceDetailDialog';

const condition = {
  resourceType: 'Condition',
  id: 'c1',
  clinicalStatus: { coding: [{ code: 'active' }] },
  code: { coding: [{ system: 'http://snomed.info/sct', code: '59621000', display: 'Essential hypertension' }] },
  onsetDateTime: '1996-09-20',
};

const setup = (props = {}) => render(
  <ThemeProvider theme={createTheme()}>
    <ResourceDetailDialog resource={condition} open onClose={vi.fn()} {...props} />
  </ThemeProvider>
);

it('shows the fields and, on request, the FHIR record', () => {
  setup();
  expect(screen.getByRole('heading', { name: 'Essential hypertension' })).toBeTruthy();
  expect(screen.getByText('SNOMED 59621000')).toBeTruthy();
  expect(screen.queryByTestId('resource-fhir-json')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /show fhir/i }));
  expect(screen.getByTestId('resource-fhir-json').textContent).toContain('"resourceType": "Condition"');
});

it('offers Edit only when the caller can edit', () => {
  const onEdit = vi.fn();
  const { unmount } = setup({ onEdit });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(onEdit).toHaveBeenCalled();
  unmount();
  setup();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});

it('renders a note\'s decoded text', () => {
  const text = 'Chief complaint: none.';
  setup({
    resource: {
      resourceType: 'DocumentReference', status: 'current',
      type: { text: 'History and physical note' },
      content: [{ attachment: { contentType: 'text/plain', data: btoa(text) } }],
    },
  });
  expect(screen.getByText(text)).toBeTruthy();
});

it('reads a bare reference and shows what it points at', async () => {
  fhirClient.read.mockResolvedValueOnce({
    resourceType: 'Encounter', type: [{ text: 'General examination of patient' }], period: { start: '2026-03-06' },
  });
  setup({ resource: { ...condition, encounter: { reference: 'Encounter/e9' } } });
  await waitFor(() => expect(screen.getByText(/General examination of patient · .*2026/)).toBeTruthy());
  expect(fhirClient.read).toHaveBeenCalledWith('Encounter', 'e9');
  expect(screen.queryByText('Encounter/e9')).toBeNull();
});

it('names the type when the reference cannot be read', async () => {
  fhirClient.read.mockRejectedValueOnce(new Error('404'));
  setup({ resource: { ...condition, encounter: { reference: 'Encounter/gone' } } });
  await waitFor(() => expect(fhirClient.read).toHaveBeenCalled());
  // the row label and its value both read "Encounter"; the id never shows
  expect((await screen.findAllByText('Encounter')).length).toBe(2);
  expect(screen.queryByText(/Encounter\/gone/)).toBeNull();
});
