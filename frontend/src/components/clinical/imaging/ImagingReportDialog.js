/**
 * Imaging Report Dialog Component - Migrated to BaseResourceDialog
 * Modern imaging report creation/editing using the new BaseResourceDialog pattern
 */
import React, { useState, useEffect, useRef } from 'react';
import StatusChip from '../shared/display/StatusChip';
import {
  Box,
  Typography,
  Paper,
  Stack,
  Alert,
  IconButton,
  Button
} from '@mui/material';
import {
  Print as PrintIcon,
  Description as ReportIcon,
  Psychology as CDSIcon
} from '@mui/icons-material';
import { format, parseISO } from 'date-fns';
import BaseResourceDialog from '../../base/BaseResourceDialog';
import DiagnosticReportFormFields from './components/DiagnosticReportFormFields';
import {
  initialValues,
  validationRules,
  parseDiagnosticReportResource,
  createDiagnosticReportResource,
  updateDiagnosticReportResource,
  getStudyDetails,
  getReportCodeFromStudy
} from './config/diagnosticReportDialogConfig';
import { useFHIRResource } from '../../../contexts/FHIRResourceContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useCDSHooks } from '../../../hooks/cds/useCDSHooks';
import { CDS_HOOK_TYPES } from '../../../constants/cdsHookTypes';
import CDSCard from '../cds/CDSCard';

// Draft report-* CDS hooks (cds-hooks/docs PRs 669-673). The spec table types
// category as a string and procedure as an array, but its JSON examples send
// FHIR CodeableConcepts, so we send those (category as a list, procedure as one).
const RAD_CATEGORY = [{
  coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'RAD' }]
}];
const SIGNED_STATUSES = ['final', 'amended'];
// report-assist is for reports still being drafted; a corrected, appended,
// cancelled or entered-in-error report is past that
const ASSIST_STATUSES = ['partial', 'preliminary'];
const NO_CARDS = { opening: [], review: [], assist: null };
// R4 resources are sent without an id key when they are not on the server yet
const withoutId = ({ id, ...rest }) => rest;
// Decision support is for a report still being drafted: both the form status and
// the report already on the server (if any) must be partial or preliminary
const canAssist = (formStatus, storedReport) =>
  ASSIST_STATUSES.includes(formStatus) &&
  (!storedReport || ASSIST_STATUSES.includes(storedReport.status));
// Hooks are advisory: report-review waits at most this long before saving anyway.
const REVIEW_TIMEOUT_MS = 3000;

const ReportCDSCards = ({ slots, notice, patientId }) => {
  const cards = [...slots.review, ...slots.opening, ...(slots.assist || [])];
  return (
    <Stack spacing={1} sx={{ mb: cards.length || notice || slots.assist ? 2 : 0 }}>
      {slots.assist && slots.assist.length === 0 && (
        <Alert severity="info">Decision support: no suggestions</Alert>
      )}
      {cards.map(card => (
        <CDSCard
          key={card.uuid}
          card={card}
          serviceId={card.serviceId}
          hookInstance={card.hookInstance}
          patientId={patientId}
          compact
        />
      ))}
      {notice && <Alert severity="info">{notice}</Alert>}
    </Stack>
  );
};

// Id of the signed-in practitioner for DiagnosticReport.performer, built as the
// rest of the app does (InboxContext); the fallbacks are not real ids.
const practitionerId = (user) =>
  user?.id || user?.practitioner_id || user?.username || 'current-user';

// FHIR Practitioner reference for the hook userId
const practitionerReference = (user) => `Practitioner/${practitionerId(user)}`;

const ImagingReportDialog = ({ 
  open, 
  onClose, 
  onSave,
  study, 
  patientId,
  mode = 'add' // 'add' | 'edit' | 'view'
}) => {
  const { getPatientResources, searchResources } = useFHIRResource();
  const { user } = useAuth();
  const { executeHook } = useCDSHooks();
  const [existingReport, setExistingReport] = useState(null);
  const [loading, setLoading] = useState(true);
  // Cards by where they came from, so a late answer for one cannot clear another.
  // assist is null until the provider asks, [] when it answered with nothing.
  const [cardSlots, setCardSlots] = useState(NO_CARDS);
  const [notice, setNotice] = useState('');
  const [assisting, setAssisting] = useState(false);

  // Identifies the current opening of the dialog (open, study, patient). Async
  // lookups and hook calls capture it and drop their result if it has moved on.
  const openToken = useRef(0);
  // The report this dialog has saved so far (a new report once it has an id)
  const savedReport = useRef(null);
  // Form state report-review has already shown cards for; an unchanged
  // second Save goes through, an edited one is reviewed again.
  const reviewedDraft = useRef(null);
  const userRef = useRef(user);
  userRef.current = user;

  // Find the existing report for this study, then fire report-view or
  // report-create for what was found. Closing resets everything.
  useEffect(() => {
    const token = ++openToken.current;
    savedReport.current = null;
    reviewedDraft.current = null;
    setCardSlots(NO_CARDS);
    setNotice('');
    setExistingReport(null);
    setLoading(true);
    setAssisting(false);
    if (open && study && patientId) {
      findExistingReport(token);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, study?.id, patientId]);

  // Unmounting ends this opening: a save or hook still in flight must not go on
  useEffect(() => () => { openToken.current += 1; }, []);

  const findExistingReport = async (token) => {
    let linkedReport = null;
    try {
      // Look for DiagnosticReport resources linked to this ImagingStudy.
      // The patient-open warm only caches LAB reports, so search the server
      // for this patient's reports and fall back to the cache if that fails.
      let diagnosticReports = getPatientResources(patientId, 'DiagnosticReport') || [];
      try {
        // Fresh from the server: a cached search would hide a report saved a minute ago
        const response = await searchResources('DiagnosticReport', {
          patient: patientId,
          _sort: '-date',
          _count: 100
        }, true);
        if (response?.resources?.length) {
          diagnosticReports = response.resources;
        }
      } catch (searchError) {
        // Keep the cached reports
      }

      // Prefer a report that links to this study; fall back to one with the
      // same procedure code
      const referencesStudy = dr =>
        [...(dr.imagingStudy || []), ...(dr.basedOn || [])].some(ref =>
          ref.reference === `ImagingStudy/${study.id}` ||
          ref.reference === study.id
        );
      const hasSameProcedure = dr => dr.code?.coding?.some(coding =>
        study.procedureCode?.[0]?.coding?.some(studyCoding =>
          coding.code === studyCoding.code && coding.system === studyCoding.system
        )
      );
      linkedReport = diagnosticReports.find(referencesStudy) ||
        diagnosticReports.find(hasSameProcedure) || null;
    } catch (error) {
      // Error finding existing report - will create new report
    }
    if (token !== openToken.current) return; // closed or moved to another study meanwhile

    setExistingReport(linkedReport);
    setLoading(false);

    // report-view for an existing report, report-create for a new one. Both
    // wait for the lookup so they describe this study's report.
    const isCurrent = () => token === openToken.current;
    if (linkedReport) {
      runReportHook(CDS_HOOK_TYPES.REPORT_VIEW, linkedReport, linkedReport.status, undefined, isCurrent, 'opening');
    } else {
      runReportHook(CDS_HOOK_TYPES.REPORT_CREATE, null, initialValues.status, undefined, isCurrent, 'opening');
    }
  };

  // Build the report-* hook context. reportId is left out only when there is no
  // saved report yet (report-create, report-assist on a new draft); report-view,
  // report-review and report-sign always have one.
  const reportHookContext = (report, status) => {
    const code = getReportCodeFromStudy(study);
    const procedure = report?.code || (code ? { coding: [code] } : undefined);
    return {
      userId: practitionerReference(userRef.current),
      patientId,
      ...(report?.id && { reportId: report.id }),
      category: RAD_CATEGORY,
      status,
      ...(procedure && { procedure })
    };
  };

  // Run one report hook and show its cards if this opening is still current.
  // Hooks are advisory: this never throws, and returns the cards found.
  const runReportHook = async (hookType, report, status, prefetch, isCurrent, slot) => {
    try {
      const result = await executeHook(hookType, reportHookContext(report, status), prefetch);
      const found = result?.cards || [];
      if (slot && isCurrent()) setCardSlots(prev => ({ ...prev, [slot]: found }));
      return found;
    } catch (error) {
      console.warn(`CDS hook ${hookType} failed`, error);
      return [];
    }
  };

  // Parse existing resource for edit mode
  const parsedInitialValues = existingReport 
    ? parseDiagnosticReportResource(existingReport)
    : {
        ...initialValues,
        reportCode: getReportCodeFromStudy(study)?.code || initialValues.reportCode
      };

  // Custom validation function
  const handleValidate = (formData) => {
    const errors = {};
    
    // Check findings requirement
    if (!formData.findings || formData.findings.trim().length < 10) {
      errors.findings = 'Findings must be at least 10 characters long';
    }
    
    // Check impression requirement
    if (!formData.impression || formData.impression.trim().length < 5) {
      errors.impression = 'Impression must be at least 5 characters long';
    }
    
    // Check status requirement
    if (!formData.status) {
      errors.status = 'Report status is required';
    }
    
    return errors;
  };

  // Build the DiagnosticReport for a form state. `base` is the report already
  // on the server (to update), or null for a new one.
  const buildReport = (formData, base) => {
    const username = practitionerId(user);
    const display = user?.display_name || 'Dr. Current User';
    return base
      ? updateDiagnosticReportResource(formData, base, username, display)
      : createDiagnosticReportResource(formData, patientId, study, username, display);
  };

  // report-assist: the provider asks for decision support on the current draft.
  // Only for a report still being drafted (see canAssist).
  const handleAssist = async (formData) => {
    if (!canAssist(formData.status, savedReport.current || existingReport)) return;
    const token = openToken.current;
    setAssisting(true);
    try {
      const base = savedReport.current || existingReport;
      const draft = buildReport(formData, base);
      // A draft that is not on the server has no usable id
      const report = base ? draft : withoutId(draft);
      await runReportHook(
        CDS_HOOK_TYPES.REPORT_ASSIST, report, formData.status, { report },
        () => token === openToken.current, 'assist'
      );
    } catch (error) {
      console.warn('CDS hook report-assist failed', error);
    } finally {
      if (token === openToken.current) setAssisting(false);
    }
  };

  // Handle save operation. Returns false to keep the dialog open (a pause for
  // report-review cards, or the dialog was closed meanwhile).
  const handleSave = async (formData, _mode, getFormData) => {
    try {
      const token = openToken.current;
      const isCurrent = () => token === openToken.current;
      setNotice('');

      // The report as it is on the server so far: the one found on open, or
      // the one this dialog already saved (so a second Save updates, not duplicates)
      let base = savedReport.current || existingReport;
      const remember = (saved) => {
        // A save that finishes after close or a study switch must not become
        // the report the next opening updates
        if (saved?.id && isCurrent()) savedReport.current = saved;
        return saved;
      };
      const isSigning = SIGNED_STATUSES.includes(formData.status) &&
        !(formData.status === 'final' && (base?.status || 'preliminary') === 'final');

      if (!isSigning) {
        remember(await onSave(buildReport(formData, base), base ? 'edit' : 'add'));
        // closed or switched while saving: return false so this save cannot close the next dialog
        if (!isCurrent()) return false;
        return;
      }

      // report-review: right before the report is signed or amended. It needs
      // a report on the server, so a new report is saved as preliminary first.
      // Skipped on the Save right after it showed cards, if nothing was edited.
      const fingerprintOf = (data) => JSON.stringify(
        [data.status, data.findings, data.impression, data.recommendations]
      );
      const fingerprint = fingerprintOf(formData);
      if (reviewedDraft.current !== fingerprint) {
        // true only when this attempt itself saved the preliminary copy
        let savedPreliminary = false;
        if (!base) {
          // quiet: the "saved" message waits for the whole save
          base = remember(
            await onSave(buildReport({ ...formData, status: 'preliminary' }, null), 'add', { quiet: true })
          );
          if (!base?.id) throw new Error('The saved report did not come back with an id');
          savedPreliminary = true;
          if (!isCurrent()) return false; // closed while saving: no review, no sign
        }
        // The draft carries the status before the change, the same as the context
        const previousStatus = base.status || 'preliminary';
        const draft = buildReport({ ...formData, status: previousStatus }, base);
        // Waits for the hook at most REVIEW_TIMEOUT_MS; a late answer is ignored
        let timedOut = false;
        let timer;
        const found = await Promise.race([
          runReportHook(
            CDS_HOOK_TYPES.REPORT_REVIEW, draft, previousStatus, { report: draft },
            () => isCurrent() && !timedOut, 'review'
          ),
          new Promise(resolve => {
            timer = setTimeout(() => { timedOut = true; resolve([]); }, REVIEW_TIMEOUT_MS);
          })
        ]);
        clearTimeout(timer);
        if (!isCurrent()) return false; // closed during review: do not sign
        // Say what is on the server when pausing: a preliminary copy saved by this
        // attempt, or nothing yet from these edits
        const savedNote = savedPreliminary
          ? ' A preliminary copy has been saved.'
          : ' Your changes are not saved yet.';
        // Edited while the review was pending: what was reviewed is not what
        // is on screen, so pause and review the new text on the next Save
        if (getFormData && fingerprintOf(getFormData()) !== fingerprint) {
          setNotice(`The report changed while it was being reviewed.${savedNote} Save again to review the changes.`);
          return false;
        }
        if (found.length > 0) {
          reviewedDraft.current = fingerprint;
          setNotice(`Report review has suggestions.${savedNote} Review them, then Save again to continue.`);
          return false;
        }
      }

      // Save as final or amended; report-sign follows with what the server returned
      const persisted = remember(await onSave(buildReport(formData, base), base ? 'edit' : 'add'));
      if (persisted?.id) {
        runReportHook(
          CDS_HOOK_TYPES.REPORT_SIGN, persisted, persisted.status || formData.status,
          { report: persisted }, isCurrent
        );
      }
      if (!isCurrent()) return false; // closed or switched while saving
    } catch (error) {
      throw new Error(error.message || 'Failed to save imaging report');
    }
  };

  // Dialog title based on mode and existing report
  const getDialogTitle = () => {
    if (existingReport) {
      return mode === 'edit' ? 'Edit Imaging Report' : 'View Imaging Report';
    }
    return 'Create Imaging Report';
  };

  // Custom dialog title with study info and print button
  const renderCustomTitle = () => {
    const studyDetails = getStudyDetails(study);
    
    return (
      <Stack direction="row" alignItems="center" justifyContent="space-between" width="100%">
        <Stack direction="row" alignItems="center" spacing={2}>
          <ReportIcon />
          <Box>
            <Typography variant="h6">
              {getDialogTitle()}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {studyDetails.modality} - {studyDetails.description}
            </Typography>
          </Box>
          {existingReport && (
            <StatusChip status={existingReport.status} />
          )}
        </Stack>
        
        <IconButton onClick={() => window.print()} size="small">
          <PrintIcon />
        </IconButton>
      </Stack>
    );
  };

  // Preview content for the stepper
  const renderPreview = (formData) => {
    const studyDetails = getStudyDetails(study);
    
    return (
      <Box>
        <Typography variant="h6" gutterBottom>
          Report Summary
        </Typography>
        
        <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
          <Typography variant="subtitle2" gutterBottom>
            Study: {studyDetails.modality} - {studyDetails.description}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Status: {formData.status} | {studyDetails.date ? format(parseISO(studyDetails.date), 'MMM d, yyyy') : 'No date'}
          </Typography>
        </Paper>

        {formData.findings && (
          <Box sx={{ mb: 2 }}>
            <Typography variant="subtitle2" gutterBottom>
              Findings
            </Typography>
            <Typography variant="body2" sx={{ 
              maxHeight: 100, 
              overflow: 'auto',
              bgcolor: 'action.hover',
              p: 1,
              borderRadius: 1
            }}>
              {formData.findings}
            </Typography>
          </Box>
        )}

        {formData.impression && (
          <Box sx={{ mb: 2 }}>
            <Typography variant="subtitle2" gutterBottom>
              Impression
            </Typography>
            <Typography variant="body2" sx={{ 
              maxHeight: 100, 
              overflow: 'auto',
              bgcolor: 'action.hover',
              p: 1,
              borderRadius: 1
            }}>
              {formData.impression}
            </Typography>
          </Box>
        )}

        {formData.recommendations && (
          <Box>
            <Typography variant="subtitle2" gutterBottom>
              Recommendations
            </Typography>
            <Typography variant="body2" sx={{ 
              maxHeight: 100, 
              overflow: 'auto',
              bgcolor: 'action.hover',
              p: 1,
              borderRadius: 1
            }}>
              {formData.recommendations}
            </Typography>
          </Box>
        )}
      </Box>
    );
  };

  if (loading) {
    return null; // Could show a loading dialog here
  }

  // Determine actual mode based on existing report
  const actualMode = existingReport ? (mode === 'add' ? 'edit' : mode) : 'add';

  return (
    <BaseResourceDialog
      // Dialog props
      open={open}
      onClose={onClose}
      title={renderCustomTitle()}
      maxWidth="lg"
      fullWidth
      
      // Resource props
      resourceType="DiagnosticReport"
      // CDS cards show in both the form and the preview
      topContent={<ReportCDSCards slots={cardSlots} notice={notice} patientId={patientId} />}
      customActions={(formData) => (
        <Button
          onClick={() => handleAssist(formData)}
          startIcon={<CDSIcon />}
          disabled={assisting || loading || !canAssist(formData.status, savedReport.current || existingReport)}
        >
          Decision support
        </Button>
      )}
      resource={existingReport}
      mode={actualMode}
      
      // Form configuration
      initialValues={parsedInitialValues}
      validationRules={validationRules}
      
      // Callbacks
      onSave={handleSave}
      onValidate={handleValidate}
      
      // UI customization
      showPreview={true}
      showCancel={true}
      renderPreview={renderPreview}
      // An existing report opens as the rendered report; Edit leads to the form.
      initialPreview={Boolean(existingReport)}
      
      // Form steps configuration. Without showStepper the base dialog never
      // advances past step 0 and findings/impression are unreachable.
      showStepper
      steps={[
        { 
          label: 'Study Review', 
          description: 'Review imaging study information' 
        },
        { 
          label: 'Findings', 
          description: 'Document imaging findings and report status' 
        },
        { 
          label: 'Interpretation', 
          description: 'Provide clinical impression and recommendations' 
        }
      ]}
    >
      <DiagnosticReportFormFields 
        study={study}
      />
    </BaseResourceDialog>
  );
};

export default ImagingReportDialog;