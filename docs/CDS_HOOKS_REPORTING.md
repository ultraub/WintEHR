# Reporting CDS Hooks (draft)

WintEHR supports five proposed CDS Hooks for diagnostic reporting. They have
hookVersion 0.1.0, specificationVersion 2.0 and maturity **0 - Draft**. They are
proposed in pull requests
[669](https://github.com/cds-hooks/docs/pull/669),
[670](https://github.com/cds-hooks/docs/pull/670),
[671](https://github.com/cds-hooks/docs/pull/671),
[672](https://github.com/cds-hooks/docs/pull/672) and
[673](https://github.com/cds-hooks/docs/pull/673) on `cds-hooks/docs`, and are
not yet in the published hook library. The hooks
originated in a SIIM Hackathon project by a Marquette University team. Names,
fields and semantics may change before they are adopted.

Services can register for them like any other hook, and they appear in
discovery and in CDS Studio.

## The hooks

| Hook | Fires | Where WintEHR fires it | Context sent |
|------|-------|------------------------|--------------|
| `report-create` | A provider starts a new report | Imaging report dialog opens and the lookup finds no report for the study | userId, patientId, category, status (`preliminary`), procedure |
| `report-view` | A provider opens an existing report, any status | Imaging report dialog opens and the lookup finds a report | userId, patientId, reportId, category, status, procedure |
| `report-assist` | A provider asks an external service for help, any time from create to sign | The "Decision support" button in the report dialog, with the current draft; on only while both the form status and the saved report (if any) are `partial` or `preliminary` | userId, patientId, category, status, procedure (reportId once the report is on the server) |
| `report-review` | Right before a report is signed or amended | Report dialog, just before saving as `final` or `amended` | userId, patientId, category, reportId (required), status (before the change), procedure |
| `report-sign` | Right after a report is signed or amended | Report dialog, after a successful save as `final` or `amended` | userId, patientId, reportId (from the saved resource), category, status (the new status), procedure |

Notes on how WintEHR fires them (`ImagingReportDialog.js`):

- `report-create` and `report-view` fire after the dialog has looked up the
  existing report for the study, so they always describe the current study.
  Closing the dialog resets it and drops any answer that arrives late.
- `report-review` and `report-sign` do not fire when a report is saved as
  `preliminary`, or re-saved as `final` when it was already `final`.
- Known limit: saving with `corrected` or `appended` fires neither review nor
  sign, the same as a final-to-final edit. Only `final` and `amended` are
  treated as signing.
- Known limit: if the dialog is closed while a new report's preliminary save is
  still in flight and the same study is reopened, that late report is not
  adopted. A second save then creates another report for the study.
- `report-review` needs a report on the server, so a new report that is saved
  straight to `final` is saved as `preliminary` first, then reviewed with that
  id, then updated to `final`. If the dialog is closed during the review, the
  preliminary report stays and nothing is signed.
- `report-review` is awaited for at most 3 seconds, then the save goes ahead
  and a late answer is ignored. If it returns cards, the save pauses (the
  dialog stays open with a notice shown below the cards) so they can be read. The next Save of the
  same text goes through without a second review; if the text was edited it is
  reviewed again. If the text is edited while the review is still running, the
  save pauses with a notice and the new text is reviewed on the next Save. When
  that Save had to save a new report as preliminary first, the notice says a
  preliminary copy has been saved; otherwise it says the changes are not saved
  yet. The
  "Imaging report saved" message shows once, after the whole save.
- Hook failures are logged and never block saving a report.
- `report-sign` uses the id and status of the resource the save returned, and
  does not fire if the save returned no id.
- The draft DiagnosticReport is sent as `prefetch.report`, with the same status
  as the context, so a service sees the unsaved text. A report not on the
  server is sent without an id.
- Returned cards show at the top of the dialog, in both the form and the
  preview (same `CDSCard` as order signing). Cards from different hooks do not
  replace each other. The dialog closes after a save, so `report-sign` cards
  are not visible there yet.
- Known limit: a card suggestion that is accepted is written to the server by
  `CDSCard`, not into the open draft, so the next Save of the dialog's own text
  would overwrite it. Suggestions that edit the report itself need the dialog
  to take them into its form; that is not built.
- `category` is `RAD`. `userId` is `Practitioner/<id>` from the signed-in user's
  `id` (or `practitioner_id`), as the rest of the app builds it. If the user has
  neither, it falls back to the username, then `current-user`, which is not a
  real Practitioner id.

## Spec mismatch on category and procedure

The spec tables type `category` and `procedure` as a string and an array, but
every JSON example sends FHIR CodeableConcepts: `category` as a list of
CodeableConcept and `procedure` as one CodeableConcept. WintEHR follows the
examples. The pydantic context models in `models.py` document the fields, but
context is not validated at runtime (no other hook's context is either), so the
backend accepts either shape, and the example service handles a bare `"RAD"` too.

## Example service

`pulmonary-nodule-followup-example` (in `backend/api/cds_hooks/services/builtin/__init__.py`)
is an educational `report-assist` service. The spec says `report-review` shall
not be used to call clinical decision support, so the example waits for the
provider to ask. For radiology reports (category `RAD`) whose text may mention a
pulmonary or lung nodule, with no follow-up wording about it, it returns one
info card suggesting the radiologist consider follow-up guidance such as the
Fleischner Society guidance.

The match is a small sentence-and-clause keyword heuristic, kept simple on
purpose: each nodule mention is checked, negated ones ("no ... or pulmonary
nodule", "nodules are absent") are skipped, a nodule needs lung context or a
size and must not be about another organ in its clause, and follow-up wording
about the nodule (including "no follow-up is required") counts as addressed.
HTML in a `presentedForm` is stripped. It states no size or interval
thresholds. It is a teaching example, not a clinical rule.

## Tests

- `backend/tests/api/cds_hooks/test_report_hooks.py` (hooks, discovery, the
  example service in both directions)
- `backend/tests/api/cds_hooks/test_hook_type_parity.py` and
  `frontend/src/constants/__tests__/cdsHookTypes.test.js` (hook list parity)
- `frontend/src/components/clinical/imaging/__tests__/ImagingReportDialog.test.jsx`
  and `ImagingReportDialog.cards.test.jsx` (firing points, pause, timeout,
  edits and close during review, reopen, card display)
- `frontend/src/components/clinical/workspace/tabs/__tests__/ImagingTab.saveReport.test.jsx`
  and `frontend/src/components/clinical/imaging/__tests__/diagnosticReportDialogConfig.test.js`
  (saving a report, the dialog staying mounted during a refresh, UTF-8 findings)
- `frontend/src/components/base/__tests__/BaseResourceDialog.test.jsx` (the form getter
  passed to `onSave`)
- `frontend/src/core/fhir/converters/__tests__/DocumentReferenceConverter.test.js`
  (UTF-8 report text in the Documentation tab)
