/**
 * RuleExplanation — "why did it fire (or not)": every define of the rule's
 * Library evaluated for the test patient (Library/$evaluate), grouped the way
 * the Rule Builder names things: checks, sets, named values, card text.
 * A cql-based service gets a flat define table.
 */
import React from 'react';
import {
  Alert,
  Box,
  Chip,
  Divider,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography
} from '@mui/material';
import {
  CheckCircle as TrueIcon,
  Cancel as FalseIcon,
  HelpOutline as NullIcon
} from '@mui/icons-material';

const fmt = (v) => {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object' && 'value' in v && 'unit' in v) return `${v.value} ${v.unit || ''}`.trim();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

const Truth = ({ value }) => {
  if (value === true) return <TrueIcon fontSize="small" color="success" aria-label="true" />;
  if (value === false) return <FalseIcon fontSize="small" color="error" aria-label="false" />;
  return <NullIcon fontSize="small" color="disabled" aria-label="no value" />;
};

const RuleExplanation = ({ explanation, checkLabels = [] }) => {
  if (!explanation) return null;
  const { error, applicability, checks = [], sets = [], named = [], card, defines, elapsed_ms: elapsedMs } = explanation;

  return (
    <Paper elevation={2} sx={{ p: 3, mb: 3 }} data-testid="rule-explanation">
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <Typography variant="h6">Why</Typography>
        <Chip size="small" icon={applicability ? <TrueIcon /> : <FalseIcon />} color={applicability ? 'success' : 'default'}
          label={applicability ? 'Rule is true for this patient' : 'Rule is false for this patient'} />
        {typeof elapsedMs === 'number' && <Typography variant="caption" color="text.secondary">{elapsedMs} ms</Typography>}
      </Stack>
      {error && (
        <Alert severity="error" sx={{ mb: 2 }} data-testid="rule-explanation-error">
          The FHIR server could not evaluate this rule: {error}
        </Alert>
      )}

      {defines && (
        <Table size="small">
          <TableHead><TableRow><TableCell>Define</TableCell><TableCell>Value</TableCell></TableRow></TableHead>
          <TableBody>
            {Object.entries(defines).map(([name, value]) => (
              <TableRow key={name}><TableCell>{name}</TableCell><TableCell sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>{fmt(value)}</TableCell></TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {checks.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Typography variant="subtitle2" gutterBottom>Checks</Typography>
          <Stack spacing={0.5}>
            {checks.map((c, i) => (
              <Stack key={c.name} direction="row" spacing={1} alignItems="center" data-testid="rule-check">
                <Truth value={c.value} />
                <Typography variant="body2">{checkLabels[i] || c.name}</Typography>
              </Stack>
            ))}
          </Stack>
        </Box>
      )}

      {sets.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Divider sx={{ mb: 1 }} />
          <Typography variant="subtitle2" gutterBottom>Clinical events found</Typography>
          <Stack spacing={1}>
            {sets.map((s) => (
              <Box key={s.name} data-testid="rule-set-result">
                <Stack direction="row" spacing={1} alignItems="center">
                  <Typography variant="body2" sx={{ fontWeight: 500 }}>{s.name}</Typography>
                  <Chip size="small" label={`${s.count} record${s.count === 1 ? '' : 's'}`} color={s.count ? 'primary' : 'default'} variant="outlined" />
                </Stack>
                {s.items?.length > 0 && (
                  <Table size="small" sx={{ mt: 0.5 }}>
                    <TableBody>
                      {s.items.map((it, j) => (
                        <TableRow key={it.id || j}>
                          <TableCell sx={{ py: 0.25 }}>{it.display || it.resourceType}</TableCell>
                          <TableCell sx={{ py: 0.25 }}>{it.date ? String(it.date).slice(0, 10) : ''}</TableCell>
                          <TableCell sx={{ py: 0.25 }}>{it.value || ''}</TableCell>
                          <TableCell sx={{ py: 0.25 }}><Typography variant="caption" color="text.secondary">{it.status || ''}</Typography></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
                {s.count > (s.items?.length || 0) && (
                  <Typography variant="caption" color="text.secondary">showing {s.items.length} of {s.count}</Typography>
                )}
              </Box>
            ))}
          </Stack>
        </Box>
      )}

      {named.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <Divider sx={{ mb: 1 }} />
          <Typography variant="subtitle2" gutterBottom>Named values</Typography>
          <Table size="small">
            <TableBody>
              {named.map((n) => (
                <TableRow key={n.name} data-testid="rule-named-result">
                  <TableCell>{n.name}</TableCell>
                  <TableCell>{n.quantity ? fmt(n.quantity) : (n.value && typeof n.value === 'object' && n.value.display) ? n.value.display : fmt(n.value)}</TableCell>
                  <TableCell>{n.date ? String(n.date).slice(0, 10) : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}

      {card && (card.summary || card.detail) && (
        <Box>
          <Divider sx={{ mb: 1 }} />
          <Typography variant="subtitle2" gutterBottom>Card text as evaluated</Typography>
          <Typography variant="body2" sx={{ fontWeight: 500 }}>{card.summary}</Typography>
          <Typography variant="body2" color="text.secondary">{card.detail}</Typography>
        </Box>
      )}
    </Paper>
  );
};

export default RuleExplanation;
