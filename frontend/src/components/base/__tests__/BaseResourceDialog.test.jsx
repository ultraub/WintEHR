/**
 * BaseResourceDialog passes onSave a getter for the form's current values, so
 * a slow save can see edits made after Save was clicked.
 */

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import BaseResourceDialog from '../BaseResourceDialog';

const Field = ({ formData, onChange }) => (
  <input
    aria-label="note"
    value={formData?.note || ''}
    onChange={(e) => onChange('note', e.target.value)}
  />
);

test('onSave gets a getter that returns the form as it is now, not as it was at Save', async () => {
  let release;
  let getter;
  const onSave = vi.fn((formData, mode, getFormData) => {
    getter = getFormData;
    return new Promise((resolve) => { release = resolve; });
  });

  render(
    <BaseResourceDialog open onClose={() => {}} onSave={onSave} initialValues={{ note: 'first' }}
      resourceType="DiagnosticReport" showPreview={false}>
      <Field />
    </BaseResourceDialog>
  );
  fireEvent.change(screen.getByLabelText('note'), { target: { value: 'changed once' } });
  const save = screen.getByRole('button', { name: /^save$/i });
  await waitFor(() => expect(save).toBeEnabled()); // change detection is debounced
  fireEvent.click(save);
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  expect(onSave.mock.calls[0][0].note).toBe('changed once');

  // edit while the save is still pending
  fireEvent.change(screen.getByLabelText('note'), { target: { value: 'edited during save' } });
  expect(getter().note).toBe('edited during save');
  expect(onSave.mock.calls[0][0].note).toBe('changed once'); // the snapshot is unchanged

  release();
});
