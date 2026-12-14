/**
 * CDS hook types — the ONE frontend list, mirroring the backend's
 * authoritative HookType enum (backend/api/cds_hooks/models.py).
 *
 * Before this file, 11 separate hook-type lists existed with memberships
 * ranging from 3 to 11 entries — a CDS service registered on any of the 5
 * non-standard hooks was invisible and uncreatable in every frontend
 * surface (bug B4, docs/ARCHITECTURE_DEBT.md). Keep this file in lockstep
 * with the backend enum; cdsHooksCompliance.test.js pins the parity.
 */

export const CDS_HOOK_TYPE_OPTIONS = [
  // The six CDS Hooks 1.0/2.0 standard hooks
  { value: 'patient-view',            label: 'Patient View',            firedBy: 'opening a chart' },
  // Deprecated by CDS Hooks in favor of order-select and order-sign. Still
  // supported; the label says so. (order-review, deprecated in the same
  // notice, was never offered here.)
  { value: 'medication-prescribe',    label: 'Medication Prescribe (deprecated)', firedBy: 'the medication dialog' },
  { value: 'order-sign',              label: 'Order Sign',              firedBy: 'the order signing dialog' },
  { value: 'order-select',            label: 'Order Select',            firedBy: 'the order composer and CPOE' },
  { value: 'encounter-start',         label: 'Encounter Start' },
  { value: 'encounter-discharge',     label: 'Encounter Discharge' },
  // Additional hooks the backend engine supports
  { value: 'allergyintolerance-create', label: 'Allergy Create' },
  { value: 'appointment-book',          label: 'Appointment Book' },
  { value: 'medication-refill',         label: 'Medication Refill' },
  { value: 'order-dispatch',            label: 'Order Dispatch' },
  { value: 'problem-list-item-create',  label: 'Problem List Item Create' },
  // Draft radiology reporting hooks (cds-hooks/docs PRs 669-673, hookVersion 0.1.0)
  { value: 'report-create',             label: 'Report Create (draft)',  firedBy: 'the imaging report dialog' },
  { value: 'report-view',               label: 'Report View (draft)',    firedBy: 'the imaging report dialog' },
  { value: 'report-assist',             label: 'Report Assist (draft)',  firedBy: 'the imaging report dialog' },
  { value: 'report-review',             label: 'Report Review (draft)',  firedBy: 'the imaging report dialog' },
  { value: 'report-sign',               label: 'Report Sign (draft)',    firedBy: 'the imaging report dialog' },
];

/**
 * `firedBy` names the clinical screen that sends the hook. Hooks without it
 * are accepted by the engine and selectable in CDS Studio, but no WintEHR
 * screen fires them yet: a service on one only runs from the Studio's Test
 * step or a direct POST to /api/cds-services/{id}. The wizard says so next to
 * the picker so a student does not build an encounter-start rule and wait.
 */
export const isHookFiredByUi = (value) =>
  Boolean(CDS_HOOK_TYPE_OPTIONS.find((o) => o.value === value)?.firedBy);

/** Enum-style map: CDS_HOOK_TYPES.PATIENT_VIEW === 'patient-view'. */
export const CDS_HOOK_TYPES = Object.fromEntries(
  CDS_HOOK_TYPE_OPTIONS.map(({ value }) => [value.replace(/-/g, '_').toUpperCase(), value])
);

/** Bare value list for validation. */
export const CDS_HOOK_TYPE_VALUES = CDS_HOOK_TYPE_OPTIONS.map(({ value }) => value);
