/**
 * The report form is rendered by BaseResourceDialog, which injects
 * `activeStep`, `onChange(field, value)` and `disabled`. These tests pin that
 * contract: the step the dialog is on is the step shown, typing reaches the
 * dialog's form state, and view mode disables the inputs.
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import DiagnosticReportFormFields from '../components/DiagnosticReportFormFields';

const study = { id: 'ct-1', procedureCode: [{ text: 'CTA chest' }] };

test('shows the step the dialog is on', () => {
  const { rerender } = render(<DiagnosticReportFormFields study={study} formData={{}} activeStep={0} />);
  expect(screen.getByText('Study Information')).toBeInTheDocument();
  rerender(<DiagnosticReportFormFields study={study} formData={{}} activeStep={1} />);
  expect(screen.getByLabelText(/Findings/)).toBeInTheDocument();
  rerender(<DiagnosticReportFormFields study={study} formData={{}} activeStep={2} />);
  expect(screen.getByLabelText(/Impression/)).toBeInTheDocument();
});

test('typing reaches the dialog through onChange(field, value)', () => {
  const onChange = vi.fn();
  render(<DiagnosticReportFormFields study={study} formData={{ findings: '' }} activeStep={1} onChange={onChange} />);
  fireEvent.change(screen.getByLabelText(/Findings/), { target: { value: 'No pulmonary embolism.' } });
  expect(onChange).toHaveBeenCalledWith('findings', 'No pulmonary embolism.');
});

test('view mode disables the inputs', () => {
  render(<DiagnosticReportFormFields study={study} formData={{ impression: 'x' }} activeStep={2} disabled />);
  expect(screen.getByLabelText(/Impression/)).toBeDisabled();
});
