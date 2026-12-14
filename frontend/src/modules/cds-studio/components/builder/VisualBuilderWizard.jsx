/**
 * Visual Builder Wizard
 *
 * Step-by-step wizard for creating CDS services visually.
 * Guides users through:
 * 1. Service Configuration (type, name, description)
 * 2. Build Logic (visual condition tree OR CQL)
 * 3. Card Design (WYSIWYG editor + suggestion action templates)
 * 4. Prefetch (auto-derived for CQL)
 * 5. Test & Deploy (run against synthetic patients, then deploy)
 *
 * The earlier "Configure Display" step was removed: its data path was broken
 * (prop-name mismatch + no runtime that consumed `display_config`), so it
 * stored values that never affected behavior. The Test and Review steps
 * were also merged — they share the same saved-draft service and the
 * review summary fits naturally above the deploy button.
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Stepper,
  Step,
  StepLabel,
  Box,
  Typography,
  Alert,
  CircularProgress,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Grid,
  Paper,
  Divider,
  Chip,
  Stack,
  FormHelperText
} from '@mui/material';

import {
  ArrowBack as BackIcon,
  ArrowForward as ForwardIcon,
  CheckCircle as DeployIcon
} from '@mui/icons-material';

import ConditionBuilder from '../builders/ConditionBuilder';
import CardDesigner from '../builders/CardDesigner';
import CQLEditor from '../builders/CQLEditor';
import RuleCQLPreview from '../builders/RuleCQLPreview';
import RuleBuilder from '../builders/RuleBuilder';
import { cardPlaceholders, emptyRule, isRuleDocument, validateRule } from '../builders/ruleModel';
import PrefetchEditor from '../builders/PrefetchEditor';
import CardPreviewPanel from '../preview/CardPreviewPanel';
import ServiceTester from '../testing/ServiceTester';
import { SERVICE_TYPES } from '../../types/serviceTypes';
import cdsStudioApi from '../../services/cdsStudioApi';
import { useAuth } from '../../../../contexts/AuthContext';
import { extractCardDefinesFromCQL, detectCardDefines } from '../../utils/cqlDefineExtractor';
import axios from 'axios';
import { CDS_HOOK_TYPE_OPTIONS, isHookFiredByUi } from '../../../../constants/cdsHookTypes';
import { STARTER_TEMPLATES } from './starterTemplates';
import {
  parseValueSetDeclarations,
  resolveValueSetReferences,
  refreshValueSetReferences,
} from './valueSetReferences';


const CQL_SERVICE_TYPE = 'cql-based';
const RULE_SERVICE_TYPE = 'rule-based';
const emptyTree = () => [{ type: 'group', operator: 'AND', conditions: [] }];

// The CQL editor reports every keystroke; wait this long before listing the
// ValueSet catalog to resolve the `valueset` declarations (valueSetReferences.js).
const VALUESET_RESOLVE_DEBOUNCE_MS = 300;

// Step 1 label varies by service type — `renderConditionBuilder` renders
// either ConditionBuilder (visual) or CQLEditor (CQL). The step list itself
// uses a single neutral label so the stepper looks the same for both paths.
const steps = [
  'Service Configuration',
  'Build Logic',
  'Design Card',
  'Prefetch',
  'Test & Deploy'
];

// Step indices — referenced by validateCurrentStep, renderStepContent, and
// the auto-save trigger in handleNext.
const STEP_PREFETCH = 3;
const STEP_TEST_DEPLOY = 4;

/**
 * Visual Builder Wizard Component
 *
 * @param {Object|null} existingService - When non-null, the wizard opens in
 *   edit mode: it fetches the deployed config + referenced ValueSets and
 *   seeds the form. The final-step button becomes "Save and Re-deploy" and
 *   submits via PUT + redeploy instead of POST + deploy. The `service_id`
 *   field is locked because the id is the stable identifier across HAPI,
 *   the DB, and the discovery response.
 */
const buildEmptyServiceConfig = (createdBy) => ({
  service_id: '',
  name: '',
  description: '',
  service_type: RULE_SERVICE_TYPE,
  category: 'preventive-care',
  hook_type: 'patient-view',
  // Rule document for rule-based services; a `[group]` tree for the legacy
  // visual type. `changeServiceType` swaps the shape when the type changes.
  conditions: emptyRule(),
  // CQL services store their logic here instead of in `conditions`. The
  // backend dispatcher reads `service_type` to decide which path runs.
  cql_source: '',
  card: {
    summary: '',
    detail: '',
    indicator: 'info',
    source: { label: '' },
    suggestions: [],
    links: []
  },
  // Backend Pydantic model (`DisplayConfiguration`) requires
  // `presentationMode`. We send the spec-default `'inline'` so saves
  // succeed; the wizard no longer surfaces display behavior because the
  // EMR runtime reads `card.displayBehavior` / `card.overrideReasons`,
  // not `service.display_config`. If someone wires per-service display
  // behavior into the runtime later, re-add the panel.
  display_config: { presentationMode: 'inline' },
  prefetch: {},
  created_by: createdBy || 'unknown'
});

const VisualBuilderWizard = ({ open, onClose, onSuccess, existingService = null }) => {
  const { user } = useAuth();
  const [activeStep, setActiveStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [testResults, setTestResults] = useState(null);

  // Service configuration state
  const [serviceConfig, setServiceConfig] = useState(() => buildEmptyServiceConfig(user?.username));

  const [savedServiceId, setSavedServiceId] = useState(null);
  // ValueSets that the current CQL references — populated when editing an
  // existing service so PR 2 (inline VS edit list) has data to render.
  // For new services this stays empty.
  const [referencedValueSets, setReferencedValueSets] = useState([]);
  const isEditMode = Boolean(existingService);
  const [appliedTemplate, setAppliedTemplate] = useState(null);

  // Replace the form with a starter template. `card` is the wizard's own
  // field name (the API calls it card_config); everything else is 1:1.
  const applyTemplate = (tpl) => {
    setServiceConfig((prev) => ({
      ...prev,
      ...tpl.config,
      created_by: prev.created_by,
      display_config: prev.display_config,
      prefetch: {},
    }));
    setAppliedTemplate(tpl.id);
    setError(null);
  };

  const isCQLService = serviceConfig.service_type === CQL_SERVICE_TYPE;
  const isRuleService = serviceConfig.service_type === RULE_SERVICE_TYPE;

  // The logic field's shape follows the type: rule document for rule-based,
  // `[group]` tree for the legacy visual type. Switching keeps whatever
  // already fits and starts the other shape empty.
  const changeServiceType = (service_type) => {
    setServiceConfig((prev) => {
      let { conditions } = prev;
      if (service_type === RULE_SERVICE_TYPE && !isRuleDocument(conditions)) conditions = emptyRule();
      if (service_type !== RULE_SERVICE_TYPE && service_type !== CQL_SERVICE_TYPE && isRuleDocument(conditions)) conditions = emptyTree();
      return { ...prev, service_type, conditions };
    });
  };

  // "Open in CQL editor" on the Show CQL panel: the compiled text becomes the
  // service's source and the service switches to cql-based. One-way: the
  // visual blocks are not regenerated from edited CQL (design §5).
  const ejectToCQL = (cql) => {
    setServiceConfig((prev) => ({ ...prev, service_type: CQL_SERVICE_TYPE, cql_source: cql }));
  };

  // When CQL defines CardSummary / CardDetail, surface them as overrides
  // so CardDesigner shows a read-only treatment instead of an editable
  // input the runtime would silently ignore. Two cases:
  //
  //   - Literal define (`define CardSummary: 'fixed string'`):
  //     extractCardDefinesFromCQL returns the unquoted value. CardDesigner
  //     shows it as a read-only preview ("from CQL CardSummary: <value>").
  //
  //   - Expression define (`define CardSummary: 'a' + ToString(b)`):
  //     extractor returns nothing (the rendered text depends on patient
  //     data the wizard can't evaluate). detectCardDefines tags it as
  //     'expression' so CardDesigner can still lock the field with a
  //     "computed by CQL — see editor" hint instead of letting the
  //     student type a static string the runtime will throw away.
  const cqlCardOverrides = useMemo(() => {
    if (!isCQLService) return {};
    const literals = extractCardDefinesFromCQL(serviceConfig.cql_source);
    const presence = detectCardDefines(serviceConfig.cql_source);
    const out = {};
    if (presence.summary) {
      out.summary = literals.summary !== undefined
        ? { kind: 'literal', value: literals.summary }
        : { kind: 'expression' };
    }
    if (presence.detail) {
      out.detail = literals.detail !== undefined
        ? { kind: 'literal', value: literals.detail }
        : { kind: 'expression' };
    }
    return out;
  }, [isCQLService, serviceConfig.cql_source]);

  // Derive the referenced ValueSets from the CQL declarations (#124): a VS
  // composed via the composer inserts a declaration into the editor, this
  // effect parses it and matches it against the catalog, so the panel works
  // in create mode too (no service row yet). Debounced: the editor reports
  // every keystroke, and each run lists the whole catalog.
  useEffect(() => {
    if (!open || !isCQLService) return undefined;
    const declarations = parseValueSetDeclarations(serviceConfig.cql_source);
    if (declarations.length === 0) {
      setReferencedValueSets([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const catalog = await cdsStudioApi.listAllValueSets();
        if (!cancelled) setReferencedValueSets(resolveValueSetReferences(declarations, catalog));
      } catch (err) {
        console.warn('Failed to resolve referenced ValueSets from CQL:', err);
      }
    }, VALUESET_RESOLVE_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, isCQLService, serviceConfig.cql_source]);

  // After a ValueSet is created or edited inside the composer, re-read the
  // rows already on the panel. On Open-to-Modify the URL has not changed,
  // only the code list, so the effect above would not run.
  const refreshReferencedValueSets = async () => {
    if (!isCQLService) return;
    try {
      const catalog = await cdsStudioApi.listAllValueSets();
      setReferencedValueSets((prev) => refreshValueSetReferences(prev, catalog));
    } catch (err) {
      console.warn('Failed to refresh referenced ValueSets', err);
    }
  };

  // Edit-mode hydration: when the wizard opens with an existing service,
  // pull its full state (config + referenced ValueSets) in one round-trip
  // and seed the form. Skips draft-save (the row already exists in DB).
  useEffect(() => {
    if (!open || !existingService) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const { data } = await axios.get(
          `/api/cds-visual-builder/services/${existingService.service_id}/full-edit-state`
        );
        if (cancelled) return;
        const svc = data.service || {};
        setServiceConfig({
          service_id: svc.service_id || existingService.service_id,
          name: svc.name || '',
          description: svc.description || '',
          service_type: svc.service_type || 'condition-based',
          category: svc.category || 'preventive-care',
          hook_type: svc.hook_type || 'patient-view',
          conditions: svc.conditions && (isRuleDocument(svc.conditions) || svc.conditions.length) ? svc.conditions : (svc.service_type === RULE_SERVICE_TYPE ? emptyRule() : emptyTree()),
          cql_source: svc.cql_source || '',
          card: svc.card_config || {
            summary: '',
            detail: '',
            indicator: 'info',
            source: { label: '' },
            suggestions: [],
            links: []
          },
          display_config: svc.display_config || { presentationMode: 'inline' },
          prefetch: svc.prefetch_config || {},
          created_by: svc.created_by || user?.username || 'unknown'
        });
        setReferencedValueSets(data.value_sets || []);
        // Save the SLUG (service_id), not the integer DB row id. The
        // PUT/DELETE/test endpoints route by `{service_id}` and look up
        // `WHERE service_id == '<slug>'`. PR #110 fixed this for the
        // freshly-saved path (handleSaveDraft → setSavedServiceId(
        // response.data.service_id)) but the edit-mode hydration path
        // here was unfixed: clicking Next on step 4 (Prefetch) calls
        // handleSaveDraft, which PUTs to `/services/<dbId>` (e.g. /35),
        // backend returns "Visual service '35' not found", error
        // banner appears on the prefetch step. Use the slug here too.
        setSavedServiceId(svc.service_id || existingService.service_id);
        setActiveStep(0);
      } catch (err) {
        if (cancelled) return;
        setError(err.response?.data?.detail || 'Failed to load service for editing');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, existingService, user?.username]);

  /**
   * Format error messages for display
   * Handles Pydantic validation errors (arrays of objects) and string errors
   */
  const formatError = (errorDetail) => {
    // Handle Pydantic validation errors (array of {type, loc, msg, input})
    if (Array.isArray(errorDetail)) {
      return errorDetail.map(err => {
        const location = err.loc ? err.loc.join('.') : 'unknown field';
        return `${location}: ${err.msg}`;
      }).join('; ');
    }

    // Handle string errors
    if (typeof errorDetail === 'string') {
      return errorDetail;
    }

    // Handle object errors
    if (errorDetail && typeof errorDetail === 'object') {
      return errorDetail.message || JSON.stringify(errorDetail);
    }

    // Fallback
    return 'An unknown error occurred';
  };

  const handleNext = async () => {
    // Validate current step before proceeding
    const validation = validateCurrentStep();
    if (!validation.valid) {
      setError(validation.error);
      return;
    }

    setError(null);

    // Save (or re-save) the draft before moving into Test & Deploy. The
    // testing UI needs a real backend service to invoke, and the FHIR-
    // preview tab in the CQL editor needs to fetch the generated
    // Library + PlanDefinition. We always re-save on entry so edits in
    // step 2/3/4 after the first save get persisted — without this the
    // test panel runs against the previously-saved CQL.
    if (activeStep === STEP_PREFETCH) {
      await handleSaveDraft();
    }

    setActiveStep((prev) => prev + 1);
  };

  const handleBack = () => {
    setError(null);
    setActiveStep((prev) => prev - 1);
  };

  const validateCurrentStep = () => {
    switch (activeStep) {
      case 0: // Service Configuration
        if (!serviceConfig.service_id) {
          return { valid: false, error: 'Service ID is required' };
        }
        if (!serviceConfig.name) {
          return { valid: false, error: 'Service name is required' };
        }
        break;

      case 1: // Build Logic — fork on service type
        if (isCQLService) {
          if (!serviceConfig.cql_source || !serviceConfig.cql_source.trim()) {
            return { valid: false, error: 'CQL is required for cql-based services' };
          }
          if (!/define\s+Applicability\s*:/m.test(serviceConfig.cql_source)) {
            return {
              valid: false,
              error: 'Your CQL must define Applicability — a Boolean expression that decides when the card fires.',
            };
          }
        } else if (isRuleService) {
          const problems = validateRule(serviceConfig.conditions);
          if (problems.length > 0) return { valid: false, error: problems[0] };
        } else if (!Array.isArray(serviceConfig.conditions) || serviceConfig.conditions.length === 0) {
          return { valid: false, error: 'At least one condition is required' };
        }
        break;

      case 2: // Card Design
        // When CQL defines CardSummary, the static summary is unreachable
        // at runtime — the dynamicValue overrides it. Skip the required
        // check in that case so the student isn't forced to type a
        // duplicate string. Same for CardDetail.
        if (!serviceConfig.card.summary && cqlCardOverrides.summary === undefined) {
          return { valid: false, error: 'Card summary is required' };
        }
        break;

      case 3: // Prefetch
        // Optional — empty prefetch is valid (services that only need patient context)
        break;

      case 4: // Test & Deploy
        // Test panel is optional but recommended; final validation happens at deploy time
        break;

      default:
        break;
    }

    return { valid: true };
  };

  const handleSaveDraft = async () => {
    setLoading(true);
    setError(null);

    try {
      // First save: POST to create. Subsequent saves (re-entering step 5
      // after edits in step 2/3/4): PUT to update the existing draft so
      // the test panel runs against current CQL/card config, not the
      // initial snapshot. The PUT path also re-materializes the HAPI
      // Library + PlanDefinition so $apply sees the latest code.
      let response;
      if (savedServiceId) {
        response = await axios.put(
          `/api/cds-visual-builder/services/${savedServiceId}`,
          {
            name: serviceConfig.name,
            description: serviceConfig.description,
            service_type: serviceConfig.service_type,
            category: serviceConfig.category,
            hook_type: serviceConfig.hook_type,
            conditions: isCQLService ? undefined : serviceConfig.conditions,
            cql_source: isCQLService ? serviceConfig.cql_source : undefined,
            card_config: serviceConfig.card,
            display_config: serviceConfig.display_config,
            prefetch_config: serviceConfig.prefetch,
          }
        );
      } else {
        response = await axios.post(
          '/api/cds-visual-builder/services',
          serviceConfig
        );
      }

      // The test endpoint URL is `/services/{service_id}/test` — the
      // *string* identifier. The backend response includes both the
      // integer DB row id (`id`) and the string identifier (`service_id`).
      // Previously we set savedServiceId to `id`, so the test endpoint
      // got "/services/123/test" and 404'd because no service has
      // `service_id == "123"`. Use service_id.
      setSavedServiceId(response.data.service_id);
      return response.data;
    } catch (err) {
      console.error('Error saving draft:', err);
      const errorMessage = formatError(err.response?.data?.detail) || 'Failed to save service';
      setError(errorMessage);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const handleDeploy = async () => {
    setLoading(true);
    setError(null);

    try {
      let serviceId = savedServiceId;
      if (isEditMode) {
        // Edit-mode: PUT the updated config (re-materializes Library +
        // PlanDefinition for CQL services, regenerates Python for visual
        // services), then deploy to bump the stable Library version and
        // refresh inlined ValueSet codes. Single-button "Save and
        // Re-deploy" — the user shouldn't have to remember a second step
        // for the deployed Library to pick up changes.
        await axios.put(
          `/api/cds-visual-builder/services/${serviceConfig.service_id}`,
          {
            name: serviceConfig.name,
            description: serviceConfig.description,
            service_type: serviceConfig.service_type,
            category: serviceConfig.category,
            hook_type: serviceConfig.hook_type,
            conditions: isCQLService ? undefined : serviceConfig.conditions,
            cql_source: isCQLService ? serviceConfig.cql_source : undefined,
            card_config: serviceConfig.card,
            display_config: serviceConfig.display_config,
            prefetch_config: serviceConfig.prefetch
          }
        );
      } else if (!serviceId) {
        const savedService = await handleSaveDraft();
        serviceId = savedService.service_id;
      }

      // Deploy. For new services this is the first stable-version upload;
      // for edits this bumps the version and re-runs `inline_value_set_retrieves`,
      // refreshing any ValueSet code edits made in this session.
      await axios.post(
        `/api/cds-visual-builder/services/${serviceConfig.service_id}/deploy`,
        {}
      );

      onSuccess?.();
      handleClose();
    } catch (err) {
      console.error('Error deploying service:', err);
      const errorMessage = formatError(err.response?.data?.detail) || 'Failed to deploy service';
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    // Reset wizard state so a subsequent Create doesn't pre-populate from
    // a stale edit, and a subsequent Edit doesn't see the previous service's
    // CQL/valuesets while the GET /full-edit-state is in flight.
    setActiveStep(0);
    setServiceConfig(buildEmptyServiceConfig(user?.username));
    setSavedServiceId(null);
    setReferencedValueSets([]);
    setTestResults(null);
    setError(null);

    onClose();
  };

  const renderStepContent = () => {
    switch (activeStep) {
      case 0:
        return renderServiceConfiguration();
      case 1:
        return renderConditionBuilder();
      case 2:
        return renderCardDesigner();
      case STEP_PREFETCH:
        return renderPrefetch();
      case STEP_TEST_DEPLOY:
        return renderTestAndDeploy();
      default:
        return null;
    }
  };

  const renderPrefetch = () => (
    <PrefetchEditor
      value={serviceConfig.prefetch || {}}
      onChange={(prefetch) => setServiceConfig({ ...serviceConfig, prefetch })}
      // Pass cqlSource only for CQL services so the "Re-derive" button
      // appears; visual services don't have it.
      cqlSource={isCQLService ? serviceConfig.cql_source : undefined}
    />
  );

  const renderServiceConfiguration = () => (
    <Box>
      <Typography variant="h6" gutterBottom>
        Service Configuration
      </Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        Configure basic service information
      </Typography>

      {/* Starter templates: a complete visual rule to open and change rather
          than a blank form. Create mode only — in edit mode the service's
          own config is the starting point. Clicking one replaces the form. */}
      {!isEditMode && (
        <Box mb={3}>
          <Typography variant="subtitle2" gutterBottom>Start from a template</Typography>
          <Stack direction="row" spacing={1} flexWrap="wrap" rowGap={1}>
            {STARTER_TEMPLATES.map((tpl) => (
              <Chip
                key={tpl.id}
                label={tpl.label}
                title={tpl.blurb}
                variant={appliedTemplate === tpl.id ? 'filled' : 'outlined'}
                color={appliedTemplate === tpl.id ? 'primary' : 'default'}
                onClick={() => applyTemplate(tpl)}
              />
            ))}
          </Stack>
          <FormHelperText>
            Each template is a working visual rule built on codes the demo patients carry. Pick one, then change anything on the next steps.
          </FormHelperText>
        </Box>
      )}

      <Grid container spacing={3}>
        <Grid item xs={12}>
          <TextField
            fullWidth
            label="Service ID"

            value={serviceConfig.service_id}
            onChange={(e) => setServiceConfig({ ...serviceConfig, service_id: e.target.value })}
            placeholder="my-preventive-care-service"
            helperText={isEditMode
              ? 'Service ID is the stable identifier in HAPI and the database; rename is not supported.'
              : 'Unique identifier for this service (lowercase, hyphens allowed)'}
            disabled={isEditMode}
            required
          />
        </Grid>

        <Grid item xs={12}>
          <TextField
            fullWidth
            label="Service Name"
            value={serviceConfig.name}
            onChange={(e) => setServiceConfig({ ...serviceConfig, name: e.target.value })}
            placeholder="Preventive Care Reminder"
            required
          />
        </Grid>

        <Grid item xs={12}>
          <TextField
            fullWidth
            multiline
            rows={3}
            label="Description"
            value={serviceConfig.description}
            onChange={(e) => setServiceConfig({ ...serviceConfig, description: e.target.value })}
            placeholder="Reminds clinicians about overdue preventive care screenings"
          />
        </Grid>

        <Grid item xs={12} md={6}>
          <FormControl fullWidth>
            <InputLabel>Service Type</InputLabel>
            <Select
              value={serviceConfig.service_type}
              onChange={(e) => changeServiceType(e.target.value)}
              label="Service Type"
            >
              {/* Use the service type's `id` (kebab-case) as the value so it
                  matches what the backend expects. The previous code used the
                  JS object key (UPPER_SNAKE_CASE), which the backend silently
                  accepted but mis-routed dispatch. */}
              {Object.keys(SERVICE_TYPES).map(typeKey => (
                <MenuItem key={typeKey} value={SERVICE_TYPES[typeKey].id}>
                  {SERVICE_TYPES[typeKey].icon ? `${SERVICE_TYPES[typeKey].icon} ` : ''}
                  {SERVICE_TYPES[typeKey].label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Grid>

        <Grid item xs={12} md={6}>
          <FormControl fullWidth>
            <InputLabel>Hook Type</InputLabel>
            <Select
              value={serviceConfig.hook_type}
              onChange={(e) => setServiceConfig({ ...serviceConfig, hook_type: e.target.value })}
              label="Hook Type"
            >
              {/* All backend-supported hooks — this wizard silently offered
                  only 3 of 11 before (B4) */}
              {CDS_HOOK_TYPE_OPTIONS.map(({ value, label, firedBy }) => (
                <MenuItem key={value} value={value}>
                  {label}{firedBy ? '' : ' — not fired by this EHR yet'}
                </MenuItem>
              ))}
            </Select>
            {/* The engine accepts every hook, but only some clinical screens
                send one. Say so here, not after the student has deployed. */}
            <FormHelperText>
              {isHookFiredByUi(serviceConfig.hook_type)
                ? `Fired by ${CDS_HOOK_TYPE_OPTIONS.find((o) => o.value === serviceConfig.hook_type)?.firedBy}.`
                : 'No WintEHR screen fires this hook yet. The service will only run from the Test step or a direct POST to /api/cds-services/{id}.'}
            </FormHelperText>
          </FormControl>
        </Grid>


        <Grid item xs={12} md={6}>
          <FormControl fullWidth>
            <InputLabel>Category</InputLabel>
            <Select
              value={serviceConfig.category}
              onChange={(e) => setServiceConfig({ ...serviceConfig, category: e.target.value })}
              label="Category"
            >
              <MenuItem value="preventive-care">Preventive Care</MenuItem>
              <MenuItem value="medication-safety">Medication Safety</MenuItem>
              <MenuItem value="diagnosis-support">Diagnosis Support</MenuItem>
              <MenuItem value="quality-improvement">Quality Improvement</MenuItem>
              <MenuItem value="cost-reduction">Cost Reduction</MenuItem>
            </Select>
          </FormControl>
        </Grid>

      </Grid>
    </Box>
  );

  const renderConditionBuilder = () => {
    if (isCQLService) {
      return (
        <Box>
          <Typography variant="h6" gutterBottom>
            Write CQL
          </Typography>
          <Typography variant="body2" color="text.secondary" paragraph>
            Author your rule in Clinical Quality Language. The bridge generates
            a FHIR Library and PlanDefinition behind the scenes; HAPI evaluates
            them via the <code>$apply</code> operation when the hook fires.
          </Typography>

          <CQLEditor
            value={serviceConfig.cql_source}
            onChange={(cql) => setServiceConfig({ ...serviceConfig, cql_source: cql })}
            // The editor renders its own ValueSet Composer modal when
            // `onOpenValueSetComposer` isn't provided. Override here only
            // if a different host wants to control the modal externally.
            onLoadFHIRPreview={async () => {
              if (!savedServiceId) return null;
              return cdsStudioApi.getServiceFHIRPreview(serviceConfig.service_id);
            }}
            referencedValueSets={referencedValueSets}
            onValueSetSaved={refreshReferencedValueSets}
          />
        </Box>
      );
    }

    if (isRuleService) {
      return (
        <Box>
          <Typography variant="h6" gutterBottom>
            Build the rule
          </Typography>
          <Typography variant="body2" color="text.secondary" paragraph>
            Name the clinical events the rule looks at, pick the values it needs, and say when it fires.
            The rule compiles to CQL (shown below) and the FHIR server evaluates it when the hook fires.
          </Typography>
          <RuleBuilder
            rule={serviceConfig.conditions}
            hookType={serviceConfig.hook_type}
            onChange={(conditions) => setServiceConfig((prev) => ({ ...prev, conditions }))}
          />
          <RuleCQLPreview
            conditions={serviceConfig.conditions}
            cardConfig={serviceConfig.card}
            serviceId={serviceConfig.service_id}
            hookType={serviceConfig.hook_type}
            onEject={ejectToCQL}
          />
        </Box>
      );
    }

    return (
      <Box>
        <Typography variant="h6" gutterBottom>
          Build Conditions
        </Typography>
        <Typography variant="body2" color="text.secondary" paragraph>
          Define when this CDS service should trigger
        </Typography>

        <ConditionBuilder
          serviceType={serviceConfig.service_type}
          conditions={serviceConfig.conditions}
          onChange={(conditions) => setServiceConfig({ ...serviceConfig, conditions })}
        />

        <RuleCQLPreview
          conditions={serviceConfig.conditions}
          cardConfig={serviceConfig.card}
          serviceId={serviceConfig.service_id}
          hookType={serviceConfig.hook_type}
          onEject={ejectToCQL}
        />
      </Box>
    );
  };

  const renderCardDesigner = () => (
    <Box>
      <Typography variant="h6" gutterBottom>
        Design CDS Card
      </Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        Design how the alert will appear to clinicians
      </Typography>

      <Grid container spacing={3}>
        <Grid item xs={12} md={7}>
          <CardDesigner
            card={serviceConfig.card}
            onChange={(card) => setServiceConfig({ ...serviceConfig, card })}
            cqlOverrides={cqlCardOverrides}
            onJumpToCQL={() => setActiveStep(1)}
          />
          {isRuleService && cardPlaceholders(serviceConfig.conditions).length > 0 && (
            <Alert severity="info" variant="outlined" sx={{ mt: 2 }} data-testid="card-placeholders">
              <Typography variant="body2" gutterBottom>
                Named values can go into the summary and detail text; they are filled in per patient:
              </Typography>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {cardPlaceholders(serviceConfig.conditions).map((ph) => (
                  <Chip key={ph} size="small" label={ph} onClick={() => setServiceConfig((prev) => ({ ...prev, card: { ...prev.card, detail: `${prev.card.detail || ''}${prev.card.detail ? ' ' : ''}${ph}` } }))} />
                ))}
              </Stack>
            </Alert>
          )}
        </Grid>

        <Grid item xs={12} md={5}>
          <Paper elevation={2} sx={{ p: 2, position: 'sticky', top: 16 }}>
            <Typography variant="subtitle2" gutterBottom>
              Live Preview
            </Typography>
            <Divider sx={{ mb: 2 }} />
            <CardPreviewPanel
              card={serviceConfig.card}
              displayConfig={serviceConfig.display_config}
              serviceId={serviceConfig.service_id || 'preview'}
            />
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );

  const renderTestAndDeploy = () => (
    <Box>
      <Typography variant="h6" gutterBottom>
        Test & Deploy
      </Typography>
      <Typography variant="body2" color="text.secondary" paragraph>
        Run the saved draft against synthetic patients, then deploy when ready.
      </Typography>

      {savedServiceId ? (
        <Box sx={{ mb: 3 }}>
          <ServiceTester
            serviceId={savedServiceId}
            serviceName={serviceConfig.name}
            serviceConfig={serviceConfig}
          />
        </Box>
      ) : (
        <Alert severity="info" sx={{ mb: 3 }}>
          Service will be saved as draft before testing.
        </Alert>
      )}

      {testResults && (
        <Alert severity="success" sx={{ mb: 2 }}>
          Service tested successfully with {testResults.cards?.length || 0} card(s) generated
        </Alert>
      )}

      {/* Review summary — combines what used to be a separate Review step */}
      <Paper elevation={1} sx={{ p: 3, mb: 3 }}>
        <Grid container spacing={2}>
          <Grid item xs={12}>
            <Typography variant="subtitle2" color="primary">
              Service Summary
            </Typography>
          </Grid>
          <Grid item xs={12} sm={6}>
            <Typography variant="caption" color="text.secondary">Service ID</Typography>
            <Typography variant="body2">{serviceConfig.service_id}</Typography>
          </Grid>
          <Grid item xs={12} sm={6}>
            <Typography variant="caption" color="text.secondary">Name</Typography>
            <Typography variant="body2">{serviceConfig.name}</Typography>
          </Grid>
          <Grid item xs={12} sm={4}>
            <Typography variant="caption" color="text.secondary">Service Type</Typography>
            {/* SERVICE_TYPES is keyed by UPPER_SNAKE_CASE; serviceConfig.service_type
                is kebab-case ids — find the matching entry by id. */}
            <Typography variant="body2">
              {Object.values(SERVICE_TYPES).find((t) => t.id === serviceConfig.service_type)?.label
                || serviceConfig.service_type}
            </Typography>
          </Grid>
          <Grid item xs={12} sm={4}>
            <Typography variant="caption" color="text.secondary">Hook Type</Typography>
            <Typography variant="body2">{serviceConfig.hook_type}</Typography>
          </Grid>
          <Grid item xs={12} sm={4}>
            <Typography variant="caption" color="text.secondary">Logic</Typography>
            <Typography variant="body2">
              {isCQLService
                ? `CQL (${(serviceConfig.cql_source || '').split('\n').length} lines)`
                : isRuleService
                  ? `Rule: ${Object.keys(serviceConfig.conditions.sets || {}).length} set(s), ${Object.keys(serviceConfig.conditions.named || {}).length} named value(s)`
                  : `${serviceConfig.conditions.length} condition(s)`}
            </Typography>
          </Grid>
          <Grid item xs={12} sm={4}>
            <Typography variant="caption" color="text.secondary">Prefetch</Typography>
            <Typography variant="body2">
              {Object.keys(serviceConfig.prefetch || {}).length} template(s)
            </Typography>
          </Grid>
          <Grid item xs={12} sm={4}>
            <Typography variant="caption" color="text.secondary">Suggestions</Typography>
            <Typography variant="body2">
              {(serviceConfig.card.suggestions || []).length}
            </Typography>
          </Grid>
        </Grid>
      </Paper>

      <Paper elevation={1} sx={{ p: 3, mb: 3 }}>
        <Typography variant="subtitle2" color="primary" gutterBottom>
          Card Preview
        </Typography>
        <CardPreviewPanel
          card={serviceConfig.card}
          serviceId={serviceConfig.service_id}
        />
      </Paper>

      <Alert severity="warning">
        <Typography variant="body2">
          <strong>Ready to deploy?</strong> Click <em>Deploy Service</em> to activate this service.
        </Typography>
      </Alert>
    </Box>
  );

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="lg"
      fullWidth
      PaperProps={{
        sx: { height: '90vh', maxHeight: '90vh' }
      }}
    >
      <DialogTitle>
        {isEditMode
          ? `Edit Service — ${existingService?.service_id || serviceConfig.service_id}`
          : 'Visual Service Builder'}
      </DialogTitle>

      <DialogContent dividers sx={{ p: 3 }}>
        {/* Stepper */}
        <Stepper activeStep={activeStep} sx={{ mb: 4 }}>
          {steps.map((label) => (
            <Step key={label}>
              <StepLabel>{label}</StepLabel>
            </Step>
          ))}
        </Stepper>

        {/* Error Display */}
        {error && (
          <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {/* Step Content */}
        <Box sx={{ minHeight: 400 }}>
          {renderStepContent()}
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button onClick={handleClose} disabled={loading}>
          Cancel
        </Button>

        <Box sx={{ flex: 1 }} />

        {activeStep > 0 && (
          <Button
            startIcon={<BackIcon />}
            onClick={handleBack}
            disabled={loading}
          >
            Back
          </Button>
        )}

        {activeStep < steps.length - 1 && (
          <Button
            variant="contained"
            endIcon={<ForwardIcon />}
            onClick={handleNext}
            disabled={loading}
          >
            {loading ? <CircularProgress size={20} /> : 'Next'}
          </Button>
        )}

        {activeStep === steps.length - 1 && (
          <Button
            variant="contained"
            color="primary"
            startIcon={<DeployIcon />}
            onClick={handleDeploy}
            disabled={loading}
          >
            {loading
              ? <CircularProgress size={20} color="inherit" />
              : (isEditMode ? 'Save and Re-deploy' : 'Deploy Service')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default VisualBuilderWizard;
