/**
 * CohortPreview — "which demo patients would get this card": evaluates the
 * rule for the first N patients on the FHIR server and lists the result.
 * Clicking a row selects that patient for a full test run.
 */
import React from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography
} from '@mui/material';
import { Groups as CohortIcon } from '@mui/icons-material';

const CohortPreview = ({ cohort, loading, onRun, onPick }) => (
  <Paper elevation={2} sx={{ p: 3, mb: 3 }} data-testid="cohort-preview">
    <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 1 }}>
      <Typography variant="h6">Who would get this card?</Typography>
      <Button size="small" variant="outlined" startIcon={loading ? <CircularProgress size={14} /> : <CohortIcon />} disabled={loading} onClick={onRun}>
        {cohort ? 'Run again' : 'Check the first 20 demo patients'}
      </Button>
      {cohort && (
        <Chip size="small" color={cohort.fired ? 'primary' : 'default'}
          label={`${cohort.fired} of ${cohort.evaluated} fire · ${cohort.total_time_ms} ms${cohort.errors ? ` · ${cohort.errors} error(s)` : ''}`} />
      )}
    </Stack>
    <Typography variant="body2" color="text.secondary" sx={{ mb: cohort ? 2 : 0 }}>
      Evaluates the saved draft for each patient in turn. Pick a row to test that patient in full.
    </Typography>
    {cohort && (
      <Box sx={{ maxHeight: 320, overflow: 'auto' }}>
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow><TableCell>Patient</TableCell><TableCell>Born</TableCell><TableCell>Result</TableCell><TableCell align="right">ms</TableCell></TableRow>
          </TableHead>
          <TableBody>
            {cohort.patients.map((row) => (
              <TableRow key={row.patient_id} hover sx={{ cursor: 'pointer' }} onClick={() => onPick(row)} data-testid="cohort-row">
                <TableCell>{row.name || row.patient_id}</TableCell>
                <TableCell>{row.birth_date || ''}</TableCell>
                <TableCell>
                  {row.error
                    ? <Chip size="small" color="error" label="error" title={row.error} />
                    : <Chip size="small" color={row.fired ? 'success' : 'default'} variant={row.fired ? 'filled' : 'outlined'} label={row.fired ? 'fires' : 'quiet'} />}
                </TableCell>
                <TableCell align="right">{row.elapsed_ms}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
    )}
  </Paper>
);

export default CohortPreview;
