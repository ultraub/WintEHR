/**
 * RuleCQLPreview — "Show CQL" for a visual rule.
 *
 * Compiles the condition tree (and card) through
 * POST /api/cds-visual-builder/rules/compile whenever it changes, debounced,
 * and shows the CQL the rule will run as. Nothing is saved. The panel also
 * offers Copy and "Open in CQL editor" (eject): the parent switches the
 * service to cql-based with this text as its source; the visual tree is
 * left behind, which the parent spells out before doing it.
 *
 * Design: docs/design/CDS_RULE_ENGINE.md §5.
 */
import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  Paper,
  Stack,
  Tooltip,
  Typography
} from '@mui/material';
import {
  Code as CodeIcon,
  ContentCopy as CopyIcon,
  ExpandLess as CollapseIcon,
  ExpandMore as ExpandIcon,
  OpenInNew as EjectIcon
} from '@mui/icons-material';
import cdsStudioApi from '../../services/cdsStudioApi';

export const COMPILE_DEBOUNCE_MS = 400;

const hasConditions = (conditions) => {
  const root = Array.isArray(conditions) ? conditions[0] : conditions;
  if (!root) return false;
  if (root.rule_version) return true;
  return Array.isArray(root.conditions) && root.conditions.length > 0;
};

const RuleCQLPreview = ({ conditions, cardConfig, serviceId, hookType, onEject }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ loading: false, result: null, error: null });
  const [copied, setCopied] = useState(false);

  const ready = hasConditions(conditions);
  // Serialise so the effect re-runs on content, not on object identity.
  const key = JSON.stringify([conditions, cardConfig, serviceId, hookType]);

  useEffect(() => {
    if (!open || !ready) return undefined;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    const timer = setTimeout(async () => {
      try {
        const result = await cdsStudioApi.compileRule({ serviceId, hookType, conditions, cardConfig });
        if (!cancelled) setState({ loading: false, result, error: null });
      } catch (err) {
        if (!cancelled) setState({ loading: false, result: null, error: err.message || String(err) });
      }
    }, COMPILE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ready, key]);

  const copy = async () => {
    if (!state.result?.cql || !navigator.clipboard) return;
    await navigator.clipboard.writeText(state.result.cql);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const result = state.result;

  return (
    <Paper variant="outlined" sx={{ mt: 2 }} data-testid="rule-cql-preview">
      <Box
        sx={{ display: 'flex', alignItems: 'center', px: 1.5, py: 0.75, cursor: 'pointer' }}
        onClick={() => setOpen((o) => !o)}
        role="button"
        aria-expanded={open}
        aria-label={open ? 'Hide CQL' : 'Show CQL'}
      >
        <CodeIcon fontSize="small" sx={{ mr: 1, color: 'text.secondary' }} />
        <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
          {open ? 'Hide CQL' : 'Show CQL'}
        </Typography>
        {result?.ok && !state.loading && <Chip size="small" label={result.library_name} sx={{ mr: 1 }} />}
        {open ? <CollapseIcon fontSize="small" /> : <ExpandIcon fontSize="small" />}
      </Box>

      <Collapse in={open} unmountOnExit>
        <Box sx={{ px: 1.5, pb: 1.5 }}>
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
            This is the Clinical Quality Language your rule compiles to. It is what the
            server evaluates when the hook fires; the visual rule stays the source of truth
            until you open it in the CQL editor.
          </Typography>

          {!ready && (
            <Alert severity="info" variant="outlined">Add a condition to see its CQL.</Alert>
          )}

          {ready && state.loading && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
              <CircularProgress size={16} />
              <Typography variant="body2" color="text.secondary">Compiling…</Typography>
            </Box>
          )}

          {ready && !state.loading && state.error && (
            <Alert severity="error" variant="outlined">{state.error}</Alert>
          )}

          {ready && !state.loading && result && !result.ok && (
            <Alert severity="warning" variant="outlined" data-testid="rule-cql-issues">
              <Typography variant="body2" gutterBottom>This rule cannot be compiled yet:</Typography>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {result.issues.map((issue) => <li key={issue}><Typography variant="body2">{issue}</Typography></li>)}
              </ul>
            </Alert>
          )}

          {ready && !state.loading && result?.ok && (
            <>
              {result.issues.length > 0 && (
                <Alert severity="warning" variant="outlined" sx={{ mb: 1 }}>
                  Some blocks were left out: {result.issues.join('; ')}
                </Alert>
              )}
              {result.warnings.length > 0 && (
                <Alert severity="info" variant="outlined" sx={{ mb: 1 }} data-testid="rule-cql-warnings">
                  {result.warnings.join('; ')}
                </Alert>
              )}
              <Box
                component="pre"
                data-testid="rule-cql-text"
                sx={{
                  m: 0,
                  p: 1.5,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 12.5,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  bgcolor: 'grey.900',
                  color: 'grey.100',
                  borderRadius: 1,
                  maxHeight: 360,
                  overflow: 'auto'
                }}
              >
                {result.cql}
              </Box>
              <Stack direction="row" spacing={1} sx={{ mt: 1 }} alignItems="center">
                <Tooltip title={copied ? 'Copied' : 'Copy CQL'}>
                  <IconButton size="small" onClick={copy} aria-label="Copy CQL">
                    <CopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                {onEject && (
                  <Button
                    size="small"
                    startIcon={<EjectIcon />}
                    onClick={() => onEject(result.cql)}
                  >
                    Open in CQL editor
                  </Button>
                )}
                <Box sx={{ flexGrow: 1 }} />
                <Typography variant="caption" color="text.secondary">
                  Editing the CQL makes it the rule; the visual blocks are not updated from it.
                </Typography>
              </Stack>
            </>
          )}
        </Box>
      </Collapse>
    </Paper>
  );
};

export default RuleCQLPreview;
