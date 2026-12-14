/**
 * Rule document helpers for the Rule Builder (rule_version 2).
 *
 * The document shape is owned by the backend (`api/cds_studio/rule_model.py`);
 * this module only knows enough to build, edit and sanity-check one in the
 * browser before the compile endpoint sees it. Keep the vocabulary here in
 * step with that file.
 */

export const RULE_VERSION = 2;

export const KINDS = [
  { id: 'Condition', label: 'Conditions (problem list)', catalogType: 'conditions', system: 'http://snomed.info/sct', dateLabel: 'onset', statuses: ['active', 'recurrence', 'relapse', 'inactive', 'remission', 'resolved'], defaultStatus: ['active'] },
  { id: 'MedicationRequest', label: 'Medication orders', catalogType: 'medications', system: 'http://www.nlm.nih.gov/research/umls/rxnorm', dateLabel: 'ordered', statuses: ['active', 'on-hold', 'completed', 'stopped', 'cancelled', 'draft'], defaultStatus: ['active'] },
  { id: 'Observation', label: 'Lab results and vitals', catalogType: 'labs', system: 'http://loinc.org', dateLabel: 'result date', statuses: ['final', 'amended', 'corrected', 'preliminary'], defaultStatus: ['final', 'amended', 'corrected'] },
  { id: 'Procedure', label: 'Procedures', catalogType: null, system: 'http://snomed.info/sct', dateLabel: 'performed', statuses: ['completed', 'in-progress'], defaultStatus: ['completed'] },
  { id: 'Immunization', label: 'Immunizations', catalogType: null, system: 'http://hl7.org/fhir/sid/cvx', dateLabel: 'given', statuses: ['completed'], defaultStatus: ['completed'] },
  { id: 'Encounter', label: 'Encounters (visits)', catalogType: null, system: 'http://snomed.info/sct', dateLabel: 'start', statuses: ['finished', 'in-progress', 'planned'], defaultStatus: [] },
  { id: 'AllergyIntolerance', label: 'Allergies', catalogType: 'allergies', system: 'http://snomed.info/sct', dateLabel: 'recorded', statuses: ['active', 'inactive', 'resolved'], defaultStatus: ['active'] },
  { id: 'ServiceRequest', label: 'Orders (service requests)', catalogType: 'labs', system: 'http://loinc.org', dateLabel: 'ordered', statuses: ['active', 'completed', 'draft'], defaultStatus: ['active'] },
  { id: 'DiagnosticReport', label: 'Diagnostic reports', catalogType: 'labs', system: 'http://loinc.org', dateLabel: 'issued', statuses: ['final'], defaultStatus: ['final'] }
];

export const WINDOW_UNITS = ['days', 'weeks', 'months', 'years'];
export const SELECTORS = [
  { id: 'latest', label: 'most recent', needsObservation: false },
  { id: 'earliest', label: 'earliest', needsObservation: false },
  { id: 'max', label: 'highest value', needsObservation: true },
  { id: 'min', label: 'lowest value', needsObservation: true },
  { id: 'count', label: 'count', needsObservation: false }
];
export const COMPARE_OPS = ['==', '!=', '>', '<', '>=', '<='];
export const BLOCK_TYPES = [
  { id: 'exists', label: 'has at least one …' },
  { id: 'count', label: 'count of … is' },
  { id: 'compare', label: 'value of … is' },
  { id: 'age', label: 'patient age is' },
  { id: 'gender', label: 'patient gender is' },
  { id: 'all', label: 'all of' },
  { id: 'any', label: 'any of' },
  { id: 'none', label: 'none of' },
  { id: 'not', label: 'not' }
];

export const kindOf = (id) => KINDS.find((k) => k.id === id) || KINDS[0];

export const isRuleDocument = (value) => Boolean(value) && !Array.isArray(value) && typeof value === 'object' && value.rule_version === RULE_VERSION;

export const emptyRule = () => ({ rule_version: RULE_VERSION, sets: {}, named: {}, when: { all: [] } });

export const emptySet = (kind = 'Condition') => {
  const k = kindOf(kind);
  return { kind: k.id, codes: null, status: [...k.defaultStatus], window: null, component: null, context: null };
};

/** Pick a set name that is not already used. */
export const uniqueName = (base, taken) => {
  const clean = (base || 'Set').replace(/"/g, '').trim() || 'Set';
  if (!taken.includes(clean)) return clean;
  let n = 2;
  while (taken.includes(`${clean} ${n}`)) n += 1;
  return `${clean} ${n}`;
};

/** The node type is the one key that is set. */
export const nodeType = (node) => Object.keys(node || {}).find((k) => node[k] !== undefined && node[k] !== null) || null;

export const emptyNode = (type) => {
  switch (type) {
    case 'exists': return { exists: '' };
    case 'count': return { count: { of: '', op: '>=', value: 1 } };
    case 'compare': return { compare: { left: '', op: '>=', value: 0, unit: null } };
    case 'age': return { age: { op: '>=', value: 65 } };
    case 'gender': return { gender: 'female' };
    case 'all': return { all: [] };
    case 'any': return { any: [] };
    case 'none': return { none: [] };
    case 'not': return { not: { exists: '' } };
    default: return { exists: '' };
  }
};

const mapNode = (node, fn) => {
  const type = nodeType(node);
  if (type === 'all' || type === 'any' || type === 'none') return { [type]: node[type].map((n) => mapNode(n, fn)) };
  if (type === 'not') return { not: mapNode(node.not, fn) };
  return fn(node, type);
};

/** Rename a set or named selection everywhere it is referenced. */
export const renameReference = (rule, from, to) => {
  const sets = {}; const named = {};
  for (const [k, v] of Object.entries(rule.sets)) sets[k === from ? to : k] = v;
  for (const [k, v] of Object.entries(rule.named)) named[k === from ? to : k] = { ...v, of: v.of === from ? to : v.of };
  const when = mapNode(rule.when, (node, type) => {
    if (type === 'exists' && node.exists === from) return { exists: to };
    if (type === 'count' && node.count.of === from) return { count: { ...node.count, of: to } };
    if (type === 'compare' && node.compare.left === from) return { compare: { ...node.compare, left: to } };
    return node;
  });
  return { ...rule, sets, named, when };
};

/** Browser-side sanity check so the author sees gaps before the compile endpoint does. */
export const validateRule = (rule) => {
  const errors = [];
  if (!isRuleDocument(rule)) return ['Not a rule document'];
  const setNames = Object.keys(rule.sets);
  const namedNames = Object.keys(rule.named);
  if (setNames.length === 0) errors.push('Add at least one set of clinical events');
  for (const [name, set] of Object.entries(rule.sets)) {
    if (!name.trim()) errors.push('A set has no name');
    if (set.codes && set.codes.codes && set.codes.codes.length === 0 && !set.codes.valueset) errors.push(`${name}: pick a code or a ValueSet, or clear the code filter`);
    if (set.window && !(set.window.last > 0)) errors.push(`${name}: the window must be a positive number`);
  }
  for (const [name, sel] of Object.entries(rule.named)) {
    if (!setNames.includes(sel.of)) errors.push(`${name}: selects from a set that does not exist`);
    else if ((sel.select === 'max' || sel.select === 'min') && rule.sets[sel.of].kind !== 'Observation') errors.push(`${name}: highest/lowest need a lab or vital set`);
  }
  let leaves = 0;
  const walk = (node, path) => {
    const type = nodeType(node);
    if (!type) { errors.push(`${path}: empty block`); return; }
    if (type === 'all' || type === 'any' || type === 'none') {
      if (node[type].length === 0) errors.push(`${path}: "${type} of" needs at least one block`);
      node[type].forEach((n, i) => walk(n, `${path}.${i + 1}`));
      return;
    }
    if (type === 'not') { walk(node.not, `${path}.not`); return; }
    leaves += 1;
    if (type === 'exists' && !setNames.includes(node.exists)) errors.push(`${path}: pick a set`);
    if (type === 'count' && !setNames.includes(node.count.of)) errors.push(`${path}: pick a set to count`);
    if (type === 'compare' && !namedNames.includes(node.compare.left)) errors.push(`${path}: pick a named value to compare`);
    if (type === 'compare' && Number.isNaN(Number(node.compare.value))) errors.push(`${path}: the comparison needs a number`);
  };
  walk(rule.when, 'when');
  if (leaves === 0 && errors.length === 0) errors.push('Add a block under "when"');
  return errors;
};

/** Placeholders the card text may use, e.g. `{Latest A1c.value}`. */
export const cardPlaceholders = (rule) => {
  const out = [];
  for (const [name, sel] of Object.entries(rule?.named || {})) {
    if (sel.select === 'count') { out.push(`{${name}}`); continue; }
    const kind = rule.sets[sel.of]?.kind;
    if (kind === 'Observation' || sel.select === 'max' || sel.select === 'min') { out.push(`{${name}.value}`); out.push(`{${name}.unit}`); }
    if (sel.select === 'latest' || sel.select === 'earliest') out.push(`{${name}.date}`);
  }
  return out;
};

/** One line per set, for the summary chip row. */
export const describeSet = (name, set) => {
  const k = kindOf(set.kind);
  const parts = [k.label.toLowerCase()];
  if (set.codes?.valueset) parts.push(`in ValueSet ${set.codes.valueset.split('/').pop()}`);
  else if (set.codes?.codes?.length) parts.push(set.codes.codes.map((c) => c.display || c.code).join(', '));
  if (set.status?.length) parts.push(`status ${set.status.join('/')}`);
  if (set.window) parts.push(`${k.dateLabel} in the last ${set.window.last} ${set.window.unit}`);
  if (set.context === 'draft-orders') parts.push('from the order being placed');
  return `${name}: ${parts.join(', ')}`;
};

/**
 * Plain-language text for a when-node, e.g. "has at least one ACE inhibitor
 * orders", "no Recent potassium results", "patient age >= 65".
 */
export const describeNode = (node) => {
  if (!node || typeof node !== 'object') return '';
  const type = nodeType(node);
  switch (type) {
    case 'exists': return `has at least one ${node.exists || '…'}`;
    case 'count': return `count of ${node.count?.of || '…'} ${node.count?.op || ''} ${node.count?.value ?? ''}`.trim();
    case 'compare': return `${node.compare?.left || '…'} ${node.compare?.op || ''} ${node.compare?.value ?? ''}${node.compare?.unit ? ` ${node.compare.unit}` : ''}`.trim();
    case 'age': return `patient age ${node.age?.op || ''} ${node.age?.value ?? ''}`.trim();
    case 'gender': return `patient gender is ${node.gender || '…'}`;
    case 'not': {
      const inner = node.not;
      if (inner && nodeType(inner) === 'exists') return `no ${inner.exists || '…'}`;
      return `not (${describeNode(inner)})`;
    }
    case 'all': return `all of: ${(node.all || []).map(describeNode).join('; ')}`;
    case 'any': return `any of: ${(node.any || []).map(describeNode).join('; ')}`;
    case 'none': return `none of: ${(node.none || []).map(describeNode).join('; ')}`;
    default: return '';
  }
};

/**
 * The checks the compiler names `Check 1..n` for a rule: the children of the
 * root group (single-child groups unwrapped), or the root block alone.
 * Mirrors `_emit_applicability` in backend/api/cds_studio/rule_compiler.py.
 */
export const rootChecks = (rule) => {
  let root = rule?.when;
  while (root && ['all', 'any'].includes(nodeType(root)) && (root.all || root.any || []).length === 1) {
    root = (root.all || root.any)[0];
  }
  if (!root) return [];
  const type = nodeType(root);
  if (['all', 'any', 'none'].includes(type)) return (root[type] || []).map(describeNode);
  return [describeNode(root)];
};
