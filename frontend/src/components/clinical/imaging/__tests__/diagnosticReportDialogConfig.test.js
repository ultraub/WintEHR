/**
 * Resources the imaging report dialog builds. R4 DiagnosticReport.basedOn
 * cannot point at an ImagingStudy (HAPI rejects it); imagingStudy is the field.
 */

import {
  createDiagnosticReportResource,
  updateDiagnosticReportResource,
  parseDiagnosticReportResource,
} from '../config/diagnosticReportDialogConfig';

const form = { status: 'final', reportCode: '18748-4', findings: 'Findings text', impression: 'Impression' };
const study = { id: 'cxr-1', description: 'Chest X-ray' };

test('a new report links the study with imagingStudy, not basedOn', () => {
  const r = createDiagnosticReportResource(form, 'pt-1', study, 'prac-7', 'Dr. Test');
  expect(r.imagingStudy).toEqual([{ reference: 'ImagingStudy/cxr-1', display: 'Chest X-ray' }]);
  expect(r.basedOn).toBeUndefined();
  expect(r.subject.reference).toBe('Patient/pt-1');
  expect(r.performer[0].reference).toBe('Practitioner/prac-7');
});

test('an update keeps the existing links', () => {
  const existing = {
    id: 'r1',
    subject: { reference: 'Patient/pt-1' },
    imagingStudy: [{ reference: 'ImagingStudy/cxr-1' }],
  };
  const r = updateDiagnosticReportResource(form, existing, 'prac-7', 'Dr. Test');
  expect(r.imagingStudy).toEqual(existing.imagingStudy);
  expect(r.id).toBe('r1');
});

test('findings with curly quotes and >= save and read back', () => {
  const findings = 'Nodule “stable”, size ≥ 6 mm, >= 3 months';
  const r = createDiagnosticReportResource({ ...form, findings }, 'pt-1', study, 'prac-7', 'Dr. Test');
  expect(parseDiagnosticReportResource(r).findings).toBe(findings);
});

test('older Latin-1 base64 findings still read', () => {
  const r = { presentedForm: [{ data: btoa('café plain') }] };
  expect(parseDiagnosticReportResource(r).findings).toBe('café plain');
});
