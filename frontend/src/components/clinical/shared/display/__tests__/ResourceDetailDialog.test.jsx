import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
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
