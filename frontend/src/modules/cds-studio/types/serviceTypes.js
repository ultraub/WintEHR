/**
 * CDS Service Type Definitions
 *
 * Defines the visual service builder schema for different clinical service types.
 * Each service type has a unique structure optimized for its clinical domain.
 */

/**
 * Service type definitions.
 *
 * Two ways to author, one engine: a rule document (`rule-based`, the Rule
 * Builder) compiled to CQL on save, or CQL text (`cql-based`). Both run
 * through HAPI `$apply`. The visual condition tree and its ids
 * (`condition-based`, `medication-based`, …) were retired in rule engine
 * phase 3b: the backend reads any such row as `rule-based` and converts the
 * tree on the next save (`docs/design/CDS_RULE_ENGINE.md`).
 */
export const SERVICE_TYPES = {
  RULE_BASED: {
    id: 'rule-based',
    label: 'Rule builder',
    description: 'Sets of clinical events, time windows and value tests; compiled to CQL and run by the FHIR server',
    icon: '🧩',
    hookTypes: ['patient-view', 'encounter-start', 'medication-prescribe', 'order-select', 'order-sign'],
    defaultHook: 'patient-view',
    // The rule document (rule_version 2) lives in `conditions`; the backend
    // compiles it to CQL on every save (docs/design/CDS_RULE_ENGINE.md).
    schema: { ruleDocument: true, recommendedDataSources: [] },
    examples: [
      'On an ACE inhibitor with no potassium result in six months',
      'Three or more ED visits in the last year',
      'Most recent HbA1c above 9% while on insulin'
    ]
  },

  CQL_BASED: {
    id: 'cql-based',
    label: 'CQL rule',
    description: 'Author rules in Clinical Quality Language; HAPI evaluates via $apply',
    icon: '📝',
    hookTypes: ['patient-view', 'medication-prescribe', 'order-select', 'encounter-start'],
    defaultHook: 'patient-view',

    // CQL services don't use the visual condition tree — logic lives in the
    // CQL `Applicability` define (gates whether the card fires) plus optional
    // `CardSummary` / `CardDetail` defines (substituted into card text via
    // PlanDefinition.action.dynamicValue at runtime).
    schema: {
      cqlAuthoring: true,
      requiredDefines: ['Applicability'],
      optionalDefines: ['CardSummary', 'CardDetail'],
      recommendedDataSources: [] // CQL declares its own data needs
    },

    examples: [
      'Use student-composed ValueSets for screening logic',
      'Date arithmetic and temporal conditions',
      'Reusable defines shared across rules'
    ]
  }
};

/**
 * Get service type by id. A retired visual id reads as the Rule Builder,
 * which is how the backend treats it.
 */
export function getServiceType(typeId) {
  const found = Object.values(SERVICE_TYPES).find((t) => t.id === typeId);
  return found || (typeId ? SERVICE_TYPES.RULE_BASED : undefined);
}

/**
 * Default card template based on service type
 */
export function getDefaultCardTemplate(typeId) {
  const templates = {
    'rule-based': {
      summary: 'Patient meets the rule',
      detail: '',
      indicator: 'info',
      suggestions: [],
      links: []
    },
    'cql-based': {
      summary: 'CDS recommendation',
      detail: '(Personalized text comes from the `CardSummary` / `CardDetail` CQL defines if present)',
      indicator: 'info',
      source: { label: 'Custom CQL Rule' },
      suggestions: [],
      links: []
    }
  };

  return templates[typeId] || templates['rule-based'];
}

export default SERVICE_TYPES;
