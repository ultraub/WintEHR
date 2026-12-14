/**
 * RuleBuilder — edits a rule_version 2 document (docs/design/CDS_RULE_ENGINE.md §4-5).
 *
 * Three areas, top to bottom:
 *   1. Sets: named groups of clinical events (kind, codes, status, window).
 *   2. Named values: "most recent of <set>", "count of <set>" … that the
 *      `when` blocks and the card text can refer to.
 *   3. When: a tree of blocks over those names.
 *
 * The card is edited in the wizard's Card step as before; the compile step
 * folds it into the document. Show CQL (RuleCQLPreview) sits below this
 * component in the wizard and compiles whatever is here.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Divider,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  Menu,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography
} from '@mui/material';
import {
  Add as AddIcon,
  Delete as DeleteIcon
} from '@mui/icons-material';
import catalogIntegrationService from '../../../../services/CatalogIntegrationService';
import cdsStudioApi from '../../services/cdsStudioApi';
import {
  BLOCK_TYPES,
  COMPARE_OPS,
  KINDS,
  SELECTORS,
  WINDOW_UNITS,
  describeSet,
  emptyNode,
  emptySet,
  kindOf,
  nodeType,
  renameReference,
  uniqueName,
  validateRule
} from './ruleModel';

const searchCatalog = async (catalogType, term) => {
  switch (catalogType) {
    case 'medications': return catalogIntegrationService.getMedications(term, 20);
    case 'conditions': return catalogIntegrationService.getConditions(term, null, 20);
    case 'labs': return catalogIntegrationService.getLabTests(term, null, 20);
    case 'allergies': return catalogIntegrationService.getMedications(term, 20);
    default: return [];
  }
};

// ---------------------------------------------------------------------------
// Code filter: any code / picked codes / ValueSet
// ---------------------------------------------------------------------------

const CodeFilterEditor = ({ set, onChange, valueSets }) => {
  const kind = kindOf(set.kind);
  const mode = set.codes?.valueset ? 'valueset' : set.codes ? 'codes' : 'any';
  const [options, setOptions] = useState([]);
  const [input, setInput] = useState('');

  useEffect(() => {
    if (mode !== 'codes' || !kind.catalogType) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const found = await searchCatalog(kind.catalogType, input);
        if (!cancelled) setOptions(Array.isArray(found) ? found : []);
      } catch { if (!cancelled) setOptions([]); }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mode, kind.catalogType, input]);

  const setMode = (next) => {
    if (next === 'any') onChange({ ...set, codes: null });
    else if (next === 'codes') onChange({ ...set, codes: { codes: [] } });
    else onChange({ ...set, codes: { valueset: valueSets[0]?.hapi_canonical_url || '' } });
  };

  const codes = set.codes?.codes || [];
  return (
    <Stack spacing={1}>
      <FormControl size="small" sx={{ minWidth: 180 }}>
        <InputLabel>Codes</InputLabel>
        <Select label="Codes" value={mode} onChange={(e) => setMode(e.target.value)} inputProps={{ 'aria-label': 'Code filter' }}>
          <MenuItem value="any">any code</MenuItem>
          <MenuItem value="codes">these codes</MenuItem>
          <MenuItem value="valueset" disabled={valueSets.length === 0}>a ValueSet{valueSets.length === 0 ? ' (none composed yet)' : ''}</MenuItem>
        </Select>
      </FormControl>
      {mode === 'codes' && (
        <Autocomplete
          multiple
          size="small"
          options={options}
          value={codes}
          inputValue={input}
          onInputChange={(_, v) => setInput(v)}
          onChange={(_, value) => onChange({ ...set, codes: { codes: value.map((c) => ({ system: c.system || kind.system, code: String(c.code), display: c.display || c.name || null })) } })}
          getOptionLabel={(o) => (typeof o === 'string' ? o : `${o.display || o.code}${o.code ? ` (${o.code})` : ''}`)}
          isOptionEqualToValue={(a, b) => a.code === b.code}
          freeSolo={!kind.catalogType}
          renderInput={(params) => <TextField {...params} label={kind.catalogType ? 'Search the catalog' : 'Type a code and press Enter'} />}
        />
      )}
      {mode === 'valueset' && (
        <FormControl size="small" sx={{ minWidth: 260 }}>
          <InputLabel>ValueSet</InputLabel>
          <Select label="ValueSet" value={set.codes.valueset || ''} onChange={(e) => onChange({ ...set, codes: { valueset: e.target.value } })}>
            {valueSets.map((vs) => <MenuItem key={vs.vs_id} value={vs.hapi_canonical_url}>{vs.title || vs.vs_id}</MenuItem>)}
          </Select>
        </FormControl>
      )}
    </Stack>
  );
};

// ---------------------------------------------------------------------------
// One set card
// ---------------------------------------------------------------------------

const SetCard = ({ name, set, onChange, onRename, onDelete, valueSets, hookType }) => {
  const kind = kindOf(set.kind);
  const [draftName, setDraftName] = useState(name);
  useEffect(() => setDraftName(name), [name]);
  const canBeDraftOrder = (set.kind === 'ServiceRequest' || set.kind === 'MedicationRequest') && /order|prescribe/.test(hookType || '');

  return (
    <Paper variant="outlined" sx={{ p: 1.5 }} data-testid={`rule-set-${name}`}>
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <TextField
          size="small"
          label="Set name"
          value={draftName}
          onChange={(e) => setDraftName(e.target.value)}
          onBlur={() => { if (draftName.trim() && draftName !== name) onRename(draftName.trim()); else setDraftName(name); }}
          inputProps={{ 'aria-label': 'Set name' }}
          sx={{ minWidth: 200 }}
        />
        <FormControl size="small" sx={{ minWidth: 220 }}>
          <InputLabel>Kind</InputLabel>
          <Select label="Kind" value={set.kind} inputProps={{ 'aria-label': 'Kind' }} onChange={(e) => onChange({ ...emptySet(e.target.value), window: set.window })}>
            {KINDS.map((k) => <MenuItem key={k.id} value={k.id}>{k.label}</MenuItem>)}
          </Select>
        </FormControl>
        <Box sx={{ flexGrow: 1 }} />
        <Tooltip title="Remove set"><IconButton size="small" onClick={onDelete} aria-label={`Remove set ${name}`}><DeleteIcon fontSize="small" /></IconButton></Tooltip>
      </Stack>

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} alignItems="flex-start">
        <CodeFilterEditor set={set} onChange={onChange} valueSets={valueSets} />
        {kind.statuses.length > 0 && (
          <FormControl size="small" sx={{ minWidth: 200 }}>
            <InputLabel>Status</InputLabel>
            <Select
              multiple
              label="Status"
              value={set.status || []}
              onChange={(e) => onChange({ ...set, status: e.target.value })}
              renderValue={(v) => (v.length ? v.join(', ') : 'any')}
              inputProps={{ 'aria-label': 'Status' }}
            >
              {kind.statuses.map((s) => <MenuItem key={s} value={s}><Checkbox size="small" checked={(set.status || []).includes(s)} />{s}</MenuItem>)}
            </Select>
          </FormControl>
        )}
        <Stack direction="row" spacing={1} alignItems="center">
          <FormControlLabel
            control={<Checkbox size="small" checked={Boolean(set.window)} onChange={(e) => onChange({ ...set, window: e.target.checked ? { last: 1, unit: 'years' } : null })} inputProps={{ 'aria-label': 'Only in a time window' }} />}
            label={`${kind.dateLabel} in the last`}
          />
          {set.window && (
            <>
              <TextField size="small" type="number" value={set.window.last} inputProps={{ min: 1, 'aria-label': 'Window length' }} sx={{ width: 80 }}
                onChange={(e) => onChange({ ...set, window: { ...set.window, last: Math.max(1, Number(e.target.value) || 1) } })} />
              <Select size="small" value={set.window.unit} inputProps={{ 'aria-label': 'Window unit' }} onChange={(e) => onChange({ ...set, window: { ...set.window, unit: e.target.value } })}>
                {WINDOW_UNITS.map((u) => <MenuItem key={u} value={u}>{u}</MenuItem>)}
              </Select>
            </>
          )}
        </Stack>
      </Stack>
      {canBeDraftOrder && (
        <FormControlLabel
          sx={{ mt: 1 }}
          control={<Checkbox size="small" checked={set.context === 'draft-orders'} onChange={(e) => onChange({ ...set, context: e.target.checked ? 'draft-orders' : null, window: e.target.checked ? null : set.window })} />}
          label="Read from the order being placed (draft orders in the hook context), not the chart"
        />
      )}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{describeSet(name, set)}</Typography>
    </Paper>
  );
};

// ---------------------------------------------------------------------------
// When: recursive block editor
// ---------------------------------------------------------------------------

const AddBlockButton = ({ onAdd, label = 'Add block' }) => {
  const [anchor, setAnchor] = useState(null);
  return (
    <>
      <Button size="small" startIcon={<AddIcon />} onClick={(e) => setAnchor(e.currentTarget)}>{label}</Button>
      <Menu open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)}>
        {BLOCK_TYPES.map((b) => <MenuItem key={b.id} onClick={() => { setAnchor(null); onAdd(emptyNode(b.id)); }}>{b.label}</MenuItem>)}
      </Menu>
    </>
  );
};

const NodeEditor = ({ node, onChange, onDelete, setNames, namedNames, named, sets, depth = 0 }) => {
  const type = nodeType(node);
  const group = type === 'all' || type === 'any' || type === 'none';
  const label = BLOCK_TYPES.find((b) => b.id === type)?.label || type;

  const setPicker = (value, onPick, ariaLabel) => (
    <FormControl size="small" sx={{ minWidth: 180 }} error={!setNames.includes(value)}>
      <InputLabel>set</InputLabel>
      <Select label="set" value={setNames.includes(value) ? value : ''} inputProps={{ 'aria-label': ariaLabel }} onChange={(e) => onPick(e.target.value)}>
        {setNames.map((n) => <MenuItem key={n} value={n}>{n}</MenuItem>)}
      </Select>
    </FormControl>
  );
  const opPicker = (value, onPick) => (
    <Select size="small" value={value} inputProps={{ 'aria-label': 'operator' }} onChange={(e) => onPick(e.target.value)}>
      {COMPARE_OPS.map((o) => <MenuItem key={o} value={o}>{o}</MenuItem>)}
    </Select>
  );

  let body = null;
  if (type === 'exists') body = setPicker(node.exists, (v) => onChange({ exists: v }), 'exists set');
  else if (type === 'count') body = (
    <>
      {setPicker(node.count.of, (v) => onChange({ count: { ...node.count, of: v } }), 'count set')}
      {opPicker(node.count.op, (v) => onChange({ count: { ...node.count, op: v } }))}
      <TextField size="small" type="number" value={node.count.value} sx={{ width: 90 }} inputProps={{ min: 0, 'aria-label': 'count value' }} onChange={(e) => onChange({ count: { ...node.count, value: Math.max(0, Number(e.target.value) || 0) } })} />
    </>
  );
  else if (type === 'compare') {
    const sel = named[node.compare.left];
    const unitAllowed = sel && sel.select !== 'count' && sets[sel.of]?.kind === 'Observation';
    body = (
      <>
        <FormControl size="small" sx={{ minWidth: 180 }} error={!namedNames.includes(node.compare.left)}>
          <InputLabel>named value</InputLabel>
          <Select label="named value" value={namedNames.includes(node.compare.left) ? node.compare.left : ''} inputProps={{ 'aria-label': 'compare value' }} onChange={(e) => onChange({ compare: { ...node.compare, left: e.target.value } })}>
            {namedNames.map((n) => <MenuItem key={n} value={n}>{n}</MenuItem>)}
          </Select>
        </FormControl>
        {opPicker(node.compare.op, (v) => onChange({ compare: { ...node.compare, op: v } }))}
        <TextField size="small" type="number" value={node.compare.value} sx={{ width: 100 }} inputProps={{ step: 'any', 'aria-label': 'compare number' }} onChange={(e) => onChange({ compare: { ...node.compare, value: e.target.value === '' ? '' : Number(e.target.value) } })} />
        {unitAllowed && (
          <TextField size="small" label="unit" value={node.compare.unit || ''} sx={{ width: 110 }} inputProps={{ 'aria-label': 'compare unit' }} placeholder="e.g. mmol/L"
            onChange={(e) => onChange({ compare: { ...node.compare, unit: e.target.value || null } })} />
        )}
      </>
    );
  }
  else if (type === 'age') body = (
    <>
      {opPicker(node.age.op, (v) => onChange({ age: { ...node.age, op: v } }))}
      <TextField size="small" type="number" value={node.age.value} sx={{ width: 90 }} inputProps={{ min: 0, 'aria-label': 'age value' }} onChange={(e) => onChange({ age: { ...node.age, value: Math.max(0, Number(e.target.value) || 0) } })} />
      <Typography variant="body2">years</Typography>
    </>
  );
  else if (type === 'gender') body = (
    <Select size="small" value={node.gender} inputProps={{ 'aria-label': 'gender' }} onChange={(e) => onChange({ gender: e.target.value })}>
      {['female', 'male', 'other', 'unknown'].map((g) => <MenuItem key={g} value={g}>{g}</MenuItem>)}
    </Select>
  );

  const childProps = { setNames, namedNames, named, sets, depth: depth + 1 };
  return (
    <Paper variant={depth === 0 ? 'elevation' : 'outlined'} elevation={0} sx={{ p: 1, pl: 1.5, borderLeft: depth > 0 ? '3px solid' : 'none', borderLeftColor: 'primary.light', bgcolor: depth % 2 ? 'action.hover' : 'transparent' }} data-testid={`rule-node-${type}`}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Chip size="small" label={label} color={group || type === 'not' ? 'primary' : 'default'} variant="outlined" />
        {body}
        <Box sx={{ flexGrow: 1 }} />
        {onDelete && <IconButton size="small" onClick={onDelete} aria-label={`Remove ${label} block`}><DeleteIcon fontSize="small" /></IconButton>}
      </Stack>
      {group && (
        <Stack spacing={1} sx={{ mt: 1, ml: 1 }}>
          {node[type].map((child, i) => (
            <NodeEditor
              key={i}
              node={child}
              onChange={(next) => onChange({ [type]: node[type].map((c, j) => (j === i ? next : c)) })}
              onDelete={() => onChange({ [type]: node[type].filter((_, j) => j !== i) })}
              {...childProps}
            />
          ))}
          <Box><AddBlockButton onAdd={(n) => onChange({ [type]: [...node[type], n] })} /></Box>
        </Stack>
      )}
      {type === 'not' && (
        <Box sx={{ mt: 1, ml: 1 }}>
          <NodeEditor node={node.not} onChange={(next) => onChange({ not: next })} {...childProps} />
        </Box>
      )}
    </Paper>
  );
};

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

const RuleBuilder = ({ rule, onChange, hookType }) => {
  const [valueSets, setValueSets] = useState([]);
  useEffect(() => {
    let cancelled = false;
    cdsStudioApi.listAllValueSets().then((rows) => { if (!cancelled) setValueSets(rows || []); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const setNames = Object.keys(rule.sets);
  const namedNames = Object.keys(rule.named);
  const errors = useMemo(() => validateRule(rule), [rule]);

  const update = (patch) => onChange({ ...rule, ...patch });
  const addSet = (kind) => {
    const name = uniqueName(kindOf(kind).label.split(' ')[0], setNames);
    update({ sets: { ...rule.sets, [name]: emptySet(kind) } });
  };
  const [kindAnchor, setKindAnchor] = useState(null);

  return (
    <Box data-testid="rule-builder">
      {errors.length > 0 && (
        <Alert severity="info" variant="outlined" sx={{ mb: 2 }} data-testid="rule-errors">
          <ul style={{ margin: 0, paddingLeft: 18 }}>{errors.map((e) => <li key={e}><Typography variant="body2">{e}</Typography></li>)}</ul>
        </Alert>
      )}

      <Typography variant="subtitle1" gutterBottom>1. Clinical events</Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        Name the groups of records the rule looks at. A set is a kind of record, optionally limited to codes, a status and a time window.
      </Typography>
      <Stack spacing={1.5}>
        {Object.entries(rule.sets).map(([name, set]) => (
          <SetCard
            key={name}
            name={name}
            set={set}
            hookType={hookType}
            valueSets={valueSets}
            onChange={(next) => update({ sets: { ...rule.sets, [name]: next } })}
            onRename={(to) => onChange(renameReference(rule, name, uniqueName(to, setNames.filter((n) => n !== name).concat(namedNames))))}
            onDelete={() => { const sets = { ...rule.sets }; delete sets[name]; update({ sets }); }}
          />
        ))}
        <Box>
          <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={(e) => setKindAnchor(e.currentTarget)}>Add set</Button>
          <Menu open={Boolean(kindAnchor)} anchorEl={kindAnchor} onClose={() => setKindAnchor(null)}>
            {KINDS.map((k) => <MenuItem key={k.id} onClick={() => { setKindAnchor(null); addSet(k.id); }}>{k.label}</MenuItem>)}
          </Menu>
        </Box>
      </Stack>

      <Divider sx={{ my: 2 }} />
      <Typography variant="subtitle1" gutterBottom>2. Named values</Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        Pick one record or a number out of a set so the rule and the card can refer to it: "most recent of Potassium", "count of ED visits".
      </Typography>
      <Stack spacing={1}>
        {Object.entries(rule.named).map(([name, sel]) => (
          <Stack key={name} direction="row" spacing={1} alignItems="center" data-testid={`rule-named-${name}`}>
            <TextField size="small" label="Name" defaultValue={name} inputProps={{ 'aria-label': 'Named value name' }} sx={{ minWidth: 180 }}
              onBlur={(e) => { const to = e.target.value.trim(); if (to && to !== name) onChange(renameReference(rule, name, uniqueName(to, setNames.concat(namedNames.filter((n) => n !== name))))); }} />
            <Select size="small" value={sel.select} inputProps={{ 'aria-label': 'Selector' }} onChange={(e) => update({ named: { ...rule.named, [name]: { ...sel, select: e.target.value } } })}>
              {SELECTORS.map((s) => <MenuItem key={s.id} value={s.id} disabled={s.needsObservation && rule.sets[sel.of]?.kind !== 'Observation'}>{s.label}</MenuItem>)}
            </Select>
            <Typography variant="body2">of</Typography>
            <FormControl size="small" sx={{ minWidth: 180 }} error={!setNames.includes(sel.of)}>
              <InputLabel>set</InputLabel>
              <Select label="set" value={setNames.includes(sel.of) ? sel.of : ''} inputProps={{ 'aria-label': 'Named value set' }} onChange={(e) => update({ named: { ...rule.named, [name]: { ...sel, of: e.target.value } } })}>
                {setNames.map((n) => <MenuItem key={n} value={n}>{n}</MenuItem>)}
              </Select>
            </FormControl>
            <IconButton size="small" aria-label={`Remove named value ${name}`} onClick={() => { const named = { ...rule.named }; delete named[name]; update({ named }); }}><DeleteIcon fontSize="small" /></IconButton>
          </Stack>
        ))}
        <Box>
          <Button size="small" variant="outlined" startIcon={<AddIcon />} disabled={setNames.length === 0}
            onClick={() => { const of = setNames[0]; update({ named: { ...rule.named, [uniqueName(`Latest ${of}`, setNames.concat(namedNames))]: { select: 'latest', of } } }); }}>
            Add named value
          </Button>
        </Box>
      </Stack>

      <Divider sx={{ my: 2 }} />
      <Typography variant="subtitle1" gutterBottom>3. When to fire</Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        The card shows when this is true for the patient.
      </Typography>
      <NodeEditor node={rule.when} onChange={(when) => update({ when })} setNames={setNames} namedNames={namedNames} named={rule.named} sets={rule.sets} />
    </Box>
  );
};

export default RuleBuilder;
