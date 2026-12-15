/**
 * ResourceDetailDialog
 * The read-only view of one clinical resource: the Chart Review card body
 * and the Pharmacy order list open it. It shows every field the resource
 * carries (resourceDetailFields.js decides the layout per type), the text
 * of a note, and the raw FHIR on request, so a learner can see the record
 * behind the card. The pencil (Edit) stays separate: it opens the type's
 * edit form.
 *
 * Props
 *   resource   the FHIR resource to show (null renders nothing)
 *   open, onClose
 *   onEdit     optional; shown as the primary action when the type has an
 *              edit form
 *   subtitle   optional line under the title (e.g. the patient)
 */
import React, { useState, useEffect } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import { Code as CodeIcon } from '@mui/icons-material';
import DialogFrame from '../../../common/DialogFrame';
import StatusChip from './StatusChip';
import { describeResource } from './resourceDetailFields';

const TYPE_LABELS = {
  Condition: 'Condition',
  MedicationRequest: 'Medication order',
  AllergyIntolerance: 'Allergy',
  Immunization: 'Immunization',
  Procedure: 'Procedure',
  CarePlan: 'Care plan',
  DocumentReference: 'Document',
};

const Row = ({ label, value }) => (
  <Box sx={{ display: 'grid', gridTemplateColumns: '140px 1fr', columnGap: 2, py: 0.5, alignItems: 'baseline' }}>
    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
      {label}
    </Typography>
    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {String(value)}
    </Typography>
  </Box>
);

const ResourceDetailDialog = ({ resource, open, onClose, onEdit, subtitle }) => {
  const [showFhir, setShowFhir] = useState(false);
  useEffect(() => { if (!open) setShowFhir(false); }, [open]);

  if (!resource) return null;
  const { title, status, sections, text } = describeResource(resource);
  const typeLabel = TYPE_LABELS[resource.resourceType] || resource.resourceType;

  return (
    <DialogFrame
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle || typeLabel}
      size="md"
      dividers
      secondaryAction={{ label: 'Close' }}
      primaryAction={onEdit ? { label: 'Edit', onClick: onEdit } : undefined}
      footerStart={(
        <Button size="small" startIcon={<CodeIcon />} onClick={() => setShowFhir((v) => !v)} aria-pressed={showFhir}>
          {showFhir ? 'Hide FHIR' : 'Show FHIR'}
        </Button>
      )}
    >
      <Stack spacing={2}>
        {status && (
          <Box>
            <StatusChip status={status} />
          </Box>
        )}

        {text != null && (
          <Paper variant="outlined" sx={{ p: 2, bgcolor: 'background.default' }}>
            <Typography variant="body2" component="pre" sx={{ m: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>
              {text}
            </Typography>
          </Paper>
        )}

        {sections.length === 0 && text == null && !showFhir && (
          <Typography variant="body2" color="text.secondary">
            No structured fields to show for this {typeLabel.toLowerCase()}. Show FHIR to see the record.
          </Typography>
        )}

        {sections.map((s) => (
          <Box key={s.heading}>
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{s.heading}</Typography>
            {s.rows.map((r) => <Row key={`${s.heading}-${r.label}`} label={r.label} value={r.value} />)}
          </Box>
        ))}

        {showFhir && (
          <Box
            component="pre"
            data-testid="resource-fhir-json"
            sx={{ m: 0, p: 1.5, fontSize: '0.75rem', lineHeight: 1.4, overflow: 'auto', maxHeight: 360, bgcolor: 'background.default', border: 1, borderColor: 'divider', borderRadius: 1 }}
          >
            {JSON.stringify(resource, null, 2)}
          </Box>
        )}
      </Stack>
    </DialogFrame>
  );
};

export default ResourceDetailDialog;
